# Empty Voice Issue - Transcription Project

This small Node.js utility uses OpenAI's audio transcription and a bit of audio processing to transcribe a single audio file and validate whether the transcription contains real speech or hallucinated/empty output.

## What it does
- Reads an audio file from the `audio/` folder (configured in `main.js`).
- Uses `ffmpeg` to denoise/convert the audio (sample rate 16 kHz, mono) into `temp/`.
- Performs audio-level analysis (max/mean volume and silence percentage).
- Sends audio to the OpenAI transcription model (`gpt-4o-transcribe`) and then validates the text locally and with a small GPT-based check (`gpt-4o-mini`).
- Cleans up temporary denoised files when appropriate.

## Prerequisites
- Node.js (v18+ recommended)
- npm or yarn
- ffmpeg available on your PATH (the script calls `ffmpeg`/`ffprobe` via the shell)
- An OpenAI API key set as an environment variable: `OPENAI_API_KEY`

## Project structure
- `main.js` - main script that processes and transcribes audio.
- `package.json` - Node project manifest.
- `audio/` - place your input audio files here (e.g. `audio-7.m4a`).
- `temp/` - temporary files created during processing (ignored by git).
- `.gitignore` - ignores `node_modules/`, `temp/`, audio binaries and other common files.

## Installation
1. Install dependencies:

```powershell
npm install
```

2. Make sure `ffmpeg` and `ffprobe` are installed and accessible from PowerShell. On Windows you can install ffmpeg and add it to PATH, or install via a package manager (e.g., scoop/chocolatey).

3. Set your OpenAI API key in the environment. In PowerShell:

```powershell
$env:OPENAI_API_KEY = "your_api_key_here"
```

Or create a `.env` file with:

```
OPENAI_API_KEY=your_api_key_here
```

## Usage
Edit `main.js` to point `audioFilePath` at the file you want to transcribe (default is `audio/audio-7.m4a` in the repo). Then run:

```powershell
node main.js
```

The script will:
- Report audio duration and analysis metrics.
- Optionally denoise the audio into `temp/denoised_*.wav`.
- If audio seems valid, send it to the transcription model and print the resulting text and validation.

## Configuration
- Change `model_name` in `main.js` if you want to use a different OpenAI audio model.
- The `denoiseAudio` function uses `ffmpeg` filters; tweak `highpass`, `afftdn` or `loudnorm` parameters for other noise profiles.

## Troubleshooting
- If you get an "Input file not found" error, confirm the `audio/` path and filename are correct.
- If transcription returns empty or obviously wrong output, check:
  - The audio's duration and max volume (the script logs these).
  - Whether `ffmpeg` conversion succeeded.
  - That `OPENAI_API_KEY` is set and valid.
- If `ffmpeg` is missing, install it and ensure `ffmpeg` and `ffprobe` are on PATH.

## Notes
- This project intentionally performs a conservative silence/hallucination check before sending audio to the API to save credits and avoid meaningless transcriptions.
- Temporary denoised files live in `temp/` and will be removed automatically when not needed.