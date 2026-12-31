# inspace

**Practice English speaking on Windows with your own ChatGPT web account.**

inspace brings ChatGPT web conversations, speaking practice, floating subtitles, dictionary lookup and learning records into one desktop app. It uses the ChatGPT website you are signed in to — no model API key is required. This project is not an official OpenAI product.

[Download Windows x64 · v0.3.3](https://github.com/redcloud-timing/inspace/releases/download/v0.3.3/inspace-0.3.3-Setup.exe) · [中文](./README.md)

## New in v0.3.3

YouTube clipping downloads overlapping segments in parallel for supported HLS audio and uses bounded requests for compatible direct streams. FFmpeg progress separates network receive speed from encoded audio output.

## Download and install

- **Requirements:** Windows 10/11 (x64)
- **Installer:** download `inspace-<version>-Setup.exe` from the Assets of the [latest GitHub Release](https://github.com/redcloud-timing/inspace/releases/latest).
- **Unsigned build:** the installer is not code-signed, so Windows SmartScreen may show “Unknown publisher” or “Windows protected your PC”. Verify the SHA-256 against the release page.

Open inspace, click **Connect ChatGPT** in the sidebar, sign in to your ChatGPT web account, then return to the practice room. This version has a separate app ID. Export a learning ZIP before upgrading, then import it in Settings.

> The current interface has no update button. Download new versions manually from Releases.

## What works after installation?

**The core app works out of the box.** The installer contains the desktop UI, dictionary tools and practice features; it does not require Python, FFmpeg or extra models:

- ChatGPT web practice (text or website voice)
- Conversation subtitles and floating subtitles
- Saved words and sentences. Follow the in-app instructions to import Open Learner Dict for lookup.
- Conversation archives, reviews, the learning center, vocabulary review and portable learning-data ZIP import/export

ChatGPT practice and reviews require internet access and a ChatGPT web account.

Video training, Python, FFmpeg and Node.js are included. Recognition, alignment and vocal separation download models on first use. Online speech requires Edge TTS. Some sites require a separate login.

## Features

- **ChatGPT web practice:** casual conversation, a friendly two-sided debate, or your own topic/material. Five coaching preferences control expression complexity, response length, initiative, correction timing and correction scope.
- **Subtitles and learning:** read conversation subtitles in a floating window, use the local dictionary, save words and sentences, and review records in the learning center. Learning data can be exported as a ZIP and imported on another computer.
- **Video speaking trainer:** blind listening, intensive listening, shadowing, full-video reading, text/PDF/DOCX materials, segment clipping, optional background-audio removal and Azure pronunciation assessment. Progress and results are kept in the learning center and do not require ChatGPT.

- **EPUB reader:** continuous reading, sentence playback, looping and voice discussion. Book contents, reading progress, speech cache and the learning methods library are outside the transfer ZIP.

## First run

1. Open inspace and click **Connect ChatGPT** in the sidebar.
2. Sign in following the instructions on the connection page.
3. Return to the practice room and choose voice or text.
4. Start a preset scenario or enter your own topic/material.
5. End the session and complete the review. The transcript is saved before the review is requested.

The ChatGPT part does not use an API key or local speech models. API-provider configuration, direct API conversations, Aliyun ASR and local VAD/TTS settings are not part of the current UI; legacy source markers in old archives remain readable.

## Continuing development

Pick a proposal from the [task list](docs/tasks.md). In a new chat in this checkout, say “Implement T06” or “Continue T06”. Run `node scripts/task.mjs 6` for scope, source paths, test commands and handoff notes. Omit the number for the list or use `--check` to validate references. See [AGENTS.md](AGENTS.md).

## Run from source

Requirements: Windows 10/11, Node.js and pnpm.

```powershell
pnpm install
pnpm dev
```

Verification:

```powershell
pnpm lint
pnpm test --maxWorkers=2
pnpm build
```

See the [trainer setup](docs/video-trainer.md) for development. Building an installer requires the Windows py launcher and x64 Python 3.11.

```powershell
pnpm package:win
```

The output is `release/inspace-<version>-Setup.exe`. Pushing a `v*` tag makes GitHub Actions build and publish a Release; see [GitHub release guide](./docs/github-release.md). See [code map](./docs/code-map.md) for modules and verification entry points.

The learning ZIP format retains its legacy identifier.

## Known limitations

- Changes to the ChatGPT website or sign-in flow can break automation and subtitle collection. Website voice availability depends on the account, network and region.
- Custom material is limited to 20,000 characters. Automatic reviews accept up to 60,000 characters of cleaned archive text; longer archives are kept intact and require manual segmented review.
- Cross-session long-term memory and topic-based retrieval are not implemented.
- Download updates manually from Releases.
- Live-account website voice, microphone input and review flows have not been manually accepted for this release.

## Privacy

- Practice, review and subtitle content is sent to OpenAI through the ChatGPT website you are signed in to.
- ChatGPT login state, settings, practice archives and saved items are stored locally. Exported transfer ZIPs contain only the selected archives, cards, training records and media; credentials, cookies, API keys and browser sessions are excluded.
- inspace no longer sends lifecycle statistics to the upstream project. Online speech synthesis sends text to the speech provider.
- Azure pronunciation assessment requires your own Azure credentials if enabled; credentials are not bundled in the installer.

## Issues

Use [GitHub Issues](https://github.com/redcloud-timing/inspace/issues). Include your Windows version, inspace version, steps to reproduce and what you observed. Do not upload ChatGPT credentials, API keys or private practice content.

## License and attribution

This project is based on [yin-yizhen/SpeakHub](https://github.com/yin-yizhen/SpeakHub) under the MIT License and remains MIT-licensed. See [LICENSE](./LICENSE). ChatGPT and OpenAI are trademarks of OpenAI; this project is not affiliated with OpenAI.
