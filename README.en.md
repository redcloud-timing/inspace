# SpeakHub · ChatGPT web edition

This local adaptation uses the ChatGPT website for English voice/text practice, subtitle collection and reviews.

Start a casual daily conversation or a friendly two-person debate in one click after connecting ChatGPT, or paste your own topic/material. Five independent coaching preferences control expression complexity, response length, initiative, correction timing and correction scope. Preferences are saved automatically.

API-provider configuration, direct API conversations, cloud ASR and local VAD/TTS model services have been removed. Voice is provided by the ChatGPT website. Subtitles, local dictionary lookup, Markdown archives, saved vocabulary/sentences and the learning center remain available. Legacy archive source markers remain readable.

Ending a practice saves the transcript before requesting a structured review in a new ChatGPT web conversation. Failed reviews can be retried from learning history. Existing ChatGPT practice conversations are not automatically deleted. Cross-session memory and theme-based retrieval are not implemented.

## Run and verify

Windows, Node.js and pnpm are required. Run pnpm install, then pnpm dev. Verify with pnpm lint, pnpm test --maxWorkers=2, and pnpm build. Read agent.md before packaging or publishing. No installer has been produced for this adaptation; upstream releases do not contain these changes.

Custom material is limited to 20,000 characters. Automatic review accepts up to 60,000 characters of cleaned archive text; longer transcripts remain fully saved and require manual segmented review. Website changes can affect automation. Live authenticated voice/review acceptance remains necessary.

## Privacy

Practice and review content is sent through your signed-in ChatGPT website. Login state and learning archives are saved locally. The original anonymous application lifecycle analytics remain enabled: installation/session identifiers, app version, platform, architecture and runtime; they do not receive practice content. The original documentation specifies Alibaba Cloud SLS storage for 90 days.

See README.md and docs/code-map.md for the current architecture.
