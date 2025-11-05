import "dotenv/config";
import fs from "fs";
import path from "path";
import OpenAI from "openai";
import { exec } from "child_process";
import { promisify } from "util";

const execPromise = promisify(exec);
const model_name = "gpt-4o-transcribe";
// const audioFilePath = "audio/audio-1.wav";
const audioFilePath = "audio/audio-7.m4a";
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

async function getAudioDuration(filePath) {
  try {
    const { stdout } = await execPromise(
      `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${filePath}"`
    );
    return parseFloat(stdout.trim());
  } catch (error) {
    console.warn("Could not get audio duration:", error.message);
    return 0;
  }
}

async function denoiseAudio(inputPath, outputPath) {
  try {
    console.log("Denoising audio...");
    const tempDir = path.dirname(outputPath);
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
    if (!fs.existsSync(inputPath)) {
      throw new Error(`Input file does not exist: ${inputPath}`);
    }

    const inputDuration = await getAudioDuration(inputPath);
    console.log(`Input audio duration: ${inputDuration.toFixed(2)}s`);

    if (inputDuration < 0.1) {
      console.log("Input audio too short, skipping denoising");
      return inputPath;
    }

    await execPromise(
      `ffmpeg -i "${inputPath}" \
        -af "highpass=f=100, \
             afftdn=nf=-20, \
             loudnorm=I=-16:TP=-1.5:LRA=11" \
        -ar 16000 \
        -ac 1 \
        "${outputPath}" -y`
    );

    if (!fs.existsSync(outputPath)) {
      throw new Error("Denoised file was not created");
    }

    const outputDuration = await getAudioDuration(outputPath);
    console.log(`Denoised audio duration: ${outputDuration.toFixed(2)}s`);

    if (outputDuration < 0.1 || outputDuration < inputDuration * 0.5) {
      console.log("Denoising removed too much audio, using original file");
      if (fs.existsSync(outputPath)) {
        fs.unlinkSync(outputPath);
      }
      return inputPath;
    }

    console.log("Audio denoised successfully");
    return outputPath;
  } catch (error) {
    console.error("Denoising failed:", error.message);
    console.log("Proceeding with original audio...");

    if (fs.existsSync(outputPath)) {
      try {
        fs.unlinkSync(outputPath);
      } catch (e) {
        console.warn("Could not delete failed denoised file:", e.message);
      }
    }

    return inputPath;
  }
}

async function analyzeAudioLevel(filePath) {
  try {
    console.log("Analyzing audio levels...");

    const { stdout } = await execPromise(
      `ffmpeg -i "${filePath}" -af "volumedetect,silencedetect=noise=-45dB:d=0.5" -f null - 2>&1`
    );

    const maxVolumeMatch = stdout.match(/max_volume: ([-\d.]+) dB/);
    const meanVolumeMatch = stdout.match(/mean_volume: ([-\d.]+) dB/);
    const silenceMatches = stdout.match(/silence_duration: ([\d.]+)/g);

    const maxVolume = maxVolumeMatch ? parseFloat(maxVolumeMatch[1]) : null;
    const meanVolume = meanVolumeMatch ? parseFloat(meanVolumeMatch[1]) : null;
    const totalSilence = silenceMatches
      ? silenceMatches.reduce((sum, match) => {
          const duration = parseFloat(match.match(/([\d.]+)/)[1]);
          return sum + duration;
        }, 0)
      : 0;

    const totalDuration = await getAudioDuration(filePath);

    const silencePercentage =
      totalDuration > 0 ? (totalSilence / totalDuration) * 100 : 0;

    const isSilent =
      totalDuration < 0.1 ||
      (maxVolume !== null && maxVolume < -60) ||
      silencePercentage > 90;

    return {
      maxVolume,
      meanVolume,
      totalDuration,
      totalSilence,
      silencePercentage,
      isSilent,
    };
  } catch (error) {
    console.warn("Could not analyze audio level:", error.message);
    return {
      maxVolume: null,
      meanVolume: null,
      totalDuration: 0,
      totalSilence: 0,
      silencePercentage: 0,
      isSilent: false,
    };
  }
}

async function processAudio() {
  console.log("Starting audio processing...\n");

  if (!fs.existsSync(audioFilePath)) {
    console.error("Input file not found:", audioFilePath);
    return;
  }

  const initialDuration = await getAudioDuration(audioFilePath);
  console.log(`Original audio duration: ${initialDuration.toFixed(2)}s\n`);

  if (initialDuration < 0.1) {
    console.log("Audio file is too short (< 0.1s) or invalid");
    return;
  }

  const denoisedPath = path.join(
    "temp",
    "denoised_" +
      path.basename(audioFilePath, path.extname(audioFilePath)) +
      ".wav"
  );
  const processedAudioPath = await denoiseAudio(audioFilePath, denoisedPath);

  const audioAnalysis = await analyzeAudioLevel(processedAudioPath);

  if (audioAnalysis.isSilent) {
    console.log(
      "\nAudio appears to be mostly silent or too short. Skipping transcription."
    );
    cleanupTempFiles(processedAudioPath);
    return;
  }

  const finalDuration = await getAudioDuration(processedAudioPath);
  if (finalDuration < 0.1) {
    console.log("\nProcessed audio is too short (< 0.1s). Cannot transcribe.");
    cleanupTempFiles(processedAudioPath);
    return;
  }

  console.log("\nTranscribing audio...");

  try {
    const transcription = await openai.audio.transcriptions.create({
      file: fs.createReadStream(processedAudioPath),
      model: model_name,
      language: "en",
      temperature: 0,
      prompt:
        "Clear speech transcription. If no speech is present, return empty.",
      response_format: "json",
    });

    console.log("Text:", transcription.text || "(empty)");

    const validation = validateTranscription(transcription, audioAnalysis);

    if (validation.status === "VALID_SPEECH") {
      console.log("\nValid transcription:");
      console.log(transcription.text);

      const gptValidation = await validateWithGPT(
        transcription.text,
        audioAnalysis
      );
      console.log("\nGPT Validation:");
      console.log(gptValidation.assessment);

      if (gptValidation.isLikelyHallucination) {
        console.log("GPT detected possible hallucination");
      }
    } else {
      console.log("\n" + validation.reason);
    }

    if (validation.status === "VALID_SPEECH") {
      console.log("\nDenoised audio saved at:", processedAudioPath);
    } else {
      cleanupTempFiles(processedAudioPath);
    }
  } catch (error) {
    console.error("\nTranscription failed:", error.message);
    cleanupTempFiles(processedAudioPath);
  }
}

function validateTranscription(transcription, audioAnalysis) {
  if (!transcription.text || transcription.text.trim().length === 0) {
    return {
      status: "NO_SPEECH",
      confidence: "HIGH",
      reason: "No transcription returned - audio is likely empty or silent",
    };
  }

  const text = transcription.text.trim();

  const hallucinations = [
    /^thank you\.?$/i,
    /^thanks for watching\.?$/i,
    /^thank you for watching\.?$/i,
    /^you$/i,
    /^\[.*\]$/,
    /^\(.*\)$/,
    /^music$/i,
    /^\.+$/,
    /^bye\.?$/i,
    /^goodbye\.?$/i,
    /^subtitles?$/i,
    /^transcription by/i,
    /^www\./i,
    /^http/i,
    /^amara\.org/i,
  ];

  const isHallucination = hallucinations.some((pattern) => pattern.test(text));

  if (isHallucination) {
    return {
      status: "HALLUCINATION",
      confidence: "HIGH",
      reason: `Detected common hallucination pattern: "${text}"`,
    };
  }

  if (text.length < 3) {
    return {
      status: "UNCLEAR",
      confidence: "MEDIUM",
      reason: `Very short transcription (${text.length} chars): "${text}"`,
    };
  }

  const words = text.toLowerCase().split(/\s+/);
  const uniqueWords = new Set(words);
  const repetitionRatio = uniqueWords.size / words.length;

  if (words.length > 5 && repetitionRatio < 0.3) {
    return {
      status: "REPETITIVE",
      confidence: "MEDIUM",
      reason: `Highly repetitive text (${(repetitionRatio * 100).toFixed(
        0
      )}% unique words) - possible hallucination`,
    };
  }

  if (audioAnalysis.maxVolume && audioAnalysis.maxVolume < -40) {
    return {
      status: "LOW_VOLUME",
      confidence: "MEDIUM",
      reason: `Very low audio volume (${audioAnalysis.maxVolume.toFixed(
        2
      )} dB) - transcription may be unreliable`,
    };
  }

  if (audioAnalysis.silencePercentage > 70) {
    return {
      status: "MOSTLY_SILENT",
      confidence: "MEDIUM",
      reason: `Audio is ${audioAnalysis.silencePercentage.toFixed(
        1
      )}% silent - transcription may be hallucinated`,
    };
  }

  return {
    status: "VALID_SPEECH",
    confidence: "HIGH",
    reason: "Transcription appears valid",
  };
}

async function validateWithGPT(transcriptionText, audioAnalysis) {
  try {
    const validation = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: `You are an expert at detecting hallucinated transcriptions from speech-to-text models. 
Common hallucinations include: generic phrases like "Thank you", "You", "Thanks for watching", 
single words, URLs, repetitive text, or nonsensical fragments.

Audio context:
- Max volume: ${audioAnalysis.maxVolume?.toFixed(2) || "N/A"} dB
- Mean volume: ${audioAnalysis.meanVolume?.toFixed(2) || "N/A"} dB
- Silence: ${audioAnalysis.silencePercentage?.toFixed(1) || "N/A"}%

Respond in JSON format:
{
  "isLikelyHallucination": boolean,
  "confidence": "high" | "medium" | "low",
  "reasoning": "brief explanation"
}`,
        },
        {
          role: "user",
          content: `Analyze this transcription: "${transcriptionText}"`,
        },
      ],
      temperature: 0,
      response_format: { type: "json_object" },
    });

    const result = JSON.parse(validation.choices[0].message.content);
    return {
      isLikelyHallucination: result.isLikelyHallucination,
      confidence: result.confidence,
      assessment: result.reasoning,
    };
  } catch (error) {
    console.warn("GPT validation failed:", error.message);
    return {
      isLikelyHallucination: false,
      confidence: "unknown",
      assessment: "Validation unavailable",
    };
  }
}

function cleanupTempFiles(filePath) {
  try {
    if (fs.existsSync(filePath) && filePath.includes("temp")) {
      fs.unlinkSync(filePath);
      console.log("Cleaned up temporary file");
    }
  } catch (error) {
    console.warn("Could not clean up temp file:", error.message);
  }
}

processAudio().catch(console.error);
