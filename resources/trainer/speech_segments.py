"""Local word alignment and practice segmentation. No online language-model calls."""
import html
import math
import re
import unicodedata
from difflib import SequenceMatcher
from task_progress import report

SAMPLE_RATE = 16000
MAX_SPEECH_TAIL = .8
_model = None
_labels = None


class AlignmentUnavailable(RuntimeError):
    pass


def clean_text(text):
    text = html.unescape(text)
    text = re.sub(r'\[[^\]]*\]|\([^)]*(?:music|applause|laughter)[^)]*\)', ' ', text, flags=re.I)
    return ' '.join(text.split())


def _letters(text):
    text = unicodedata.normalize('NFKD', text.replace('’', "'")).encode('ascii', 'ignore').decode()
    return re.sub(r"[^A-Z']", '', text.upper())


def repeated_caption(text):
    # Rolling captions can embed an entire phrase twice in one legacy cue.
    # Ask ASR to resolve it from sound; never delete a possible spoken repetition.
    tokens = [_letters(word) for word in clean_text(text).split()]
    for size in range(3, len(tokens)//2+1):
        for start in range(len(tokens)-2*size+1):
            if tokens[start:start+size] == tokens[start+size:start+2*size]:
                return True
    return False


def _load_model():
    global _model, _labels
    if _model is None:
        report('models', detail='alignment')
        import torch
        import torchaudio
        torch.set_num_threads(4)
        bundle = torchaudio.pipelines.WAV2VEC2_ASR_BASE_960H
        try:
            _model = bundle.get_model(dl_kwargs={'progress': False}).eval()
        except Exception as error:
            raise AlignmentUnavailable('无法准备英语对齐模型，请检查网络和训练环境后重试。') from error
        _labels = bundle.get_labels()
    return _model, _labels


def align_words(samples, text):
    """Return word positions relative to samples, or reject an unreliable transcript."""
    import torch
    import torchaudio
    display = clean_text(text).split()
    # Numeric spellings are ambiguous (e.g. 1900); use speech recognition for this window.
    if not display or repeated_caption(text) or any(re.search(r'\d', w) or not _letters(w) for w in display):
        raise ValueError('Subtitle needs speech recognition')
    model, labels = _load_model()
    report('aligning', detail='alignment')
    dictionary = {char: i for i, char in enumerate(labels)}
    normalized = [_letters(w) for w in display]
    transcript = '|'.join(normalized)
    with torch.inference_mode():
        emission, _ = model(torch.from_numpy(samples.copy()).unsqueeze(0))
        emission = emission.log_softmax(-1)
        greedy = torch.unique_consecutive(emission[0].argmax(-1)).tolist()
        decoded = ''.join(labels[i] for i in greedy if i).replace('|', '')
        # Do not force unrelated text onto speech. This is a heuristic, not a probability.
        if SequenceMatcher(None, ''.join(normalized), decoded, autojunk=False).ratio() < .55:
            raise ValueError('Subtitle differs from audio')
        targets = torch.tensor([[dictionary[c] for c in transcript]], dtype=torch.int64)
        paths, scores = torchaudio.functional.forced_align(emission, targets)
        spans = torchaudio.functional.merge_tokens(paths[0], scores[0].exp())
    if len(spans) != len(transcript):
        raise ValueError('Incomplete alignment')
    ratio = len(samples) / SAMPLE_RATE / emission.shape[1]
    words, cursor = [], 0
    for original, normalized_word in zip(display, normalized):
        chars = spans[cursor:cursor + len(normalized_word)]
        start, end = chars[0].start * ratio, chars[-1].end * ratio
        score = sum(c.score for c in chars) / len(chars)
        words.append({'w': original, 't': start, 'd': end - start, 'score': score, 'timing': 'aligned'})
        cursor += len(normalized_word) + 1  # word delimiter
    if (sum(w['score'] < .2 for w in words) > len(words) * .2
            or any(w['d'] <= 0 or w['d'] > .8 + .04 * len(_letters(w['w'])) for w in words)):
        raise ValueError('Low-confidence alignment')
    return words


def cue_windows(cues, duration):
    """Group nearby caption cues, keeping inference windows bounded on CPU."""
    groups = []
    previous = None
    for start, end, raw in sorted(cues):
        text = clean_text(raw)
        if not text or end <= 0 or start >= duration:
            continue
        if previous and text == previous[0] and start < previous[1]:
            continue
        previous = (text, end)
        start, end = max(0., start), min(duration, end)
        if end <= start:
            continue
        if groups and start - groups[-1][1] < 1 and end - groups[-1][0] <= 22:
            groups[-1][1] = max(end, groups[-1][1])
            groups[-1][2] += ' ' + text
        else:
            groups.append([start, end, text])
    windows = []
    for i, (start, end, text) in enumerate(groups):
        left = max(0., start - .6)
        right = min(duration, end + .6)
        if i:
            left = max(left, (groups[i-1][1] + start) / 2)
        if i + 1 < len(groups):
            right = min(right, (end + groups[i+1][0]) / 2)
        if right <= left:
            continue
        if right - left <= 28:
            windows.append((left, right, text))
        else:
            # Old materials can contain minute-long caption blocks. Re-recognize them
            # in bounded windows rather than inventing uniformly spaced word timestamps.
            count = math.ceil((right - left) / 24)
            for j in range(count):
                windows.append((left + (right-left)*j/count, left + (right-left)*(j+1)/count, None))
    return windows


_ABBREVIATIONS = {'mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'st.', 'jr.', 'sr.', 'e.g.', 'i.e.', 'u.s.', 'u.k.'}
_ATTACHED = {'a', 'an', 'the', 'to', 'of', 'for', 'with', 'at', 'from', 'by', 'in', 'on', 'into', 'about',
             'my', 'your', 'his', 'her', 'our', 'their', 'its', 'this', 'that', 'these', 'those',
             'and', 'or', 'but', 'because', 'although', 'if', 'unless', 'than',
             'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'can', 'could', 'will', 'would',
             'should', 'must', 'not', 'very', 'really', 'each', 'every', 'some', 'any', 'own',
             'new', 'different', 'other', 'great', 'good', 'amazing'}
_CLAUSES = {'but', 'because', 'although', 'while', 'whereas', 'unless', 'which', 'who', 'when', 'if', 'so'}
_SENTENCE_CLOSERS = '"”’\')]»'
MAX_CHUNK_DURATION = 14.0
MAX_CHUNK_WORDS = 40
MAX_SENTENCE_DURATION = 45.0
MAX_SENTENCE_WORDS = 80
MIN_NATURAL_PAUSE = 2.5


def _validate_words(words, duration):
    for i, word in enumerate(words):
        if (not all(math.isfinite(word[k]) for k in ('t', 'd')) or word['t'] < 0 or word['d'] <= 0
                or word['t'] + word['d'] > duration + .03
                or (i and word['t'] < words[i-1]['t'] + words[i-1]['d'] - .03)):
            raise ValueError('Invalid or overlapping word times')


def _is_sentence_end(word):
    """Recognize sentence-final .?! while ignoring abbreviations and initials."""
    raw = word['w'].strip().lower()
    while raw and raw[-1] in _SENTENCE_CLOSERS:
        raw = raw[:-1]
    if not raw.endswith(('.', '?', '!')):
        return False
    if raw.endswith('.') and (raw in _ABBREVIATIONS or re.fullmatch(r'[a-z]\.', raw)):
        return False
    return True


def _unit_boundaries(words):
    """Protected chains are atomic: punctuation and length limits must not cut them."""
    return [0] + [i for i in range(1, len(words)) if not words[i-1].get('joinNext')] + [len(words)]


def _boundary(words, end):
    """Reward punctuation/pauses and avoid splitting short grammatical dependencies."""
    word = words[end-1]
    raw = word['w'].lower().rstrip('"”\')')
    gap = max(0, words[end]['t'] - word['t'] - word['d']) if end < len(words) else 1
    if _is_sentence_end(word):
        return -7
    score = -min(gap, 1.2) * 5
    if raw.endswith((',', ';', ':')):
        score -= 3
    if end < len(words) and _letters(words[end]['w']).lower() in _CLAUSES:
        score -= 2
    if raw in _ATTACHED:
        score += 9
    if end < len(words) and raw in {'going', 'want', 'have', 'used'} and _letters(words[end]['w']).lower() == 'to':
        score += 9
    return score


def group_natural_sentences(words, duration):
    """Return natural sentences as word-index pairs.

    Punctuation is the only normal sentence boundary. Without punctuation, a
    long pause (at least 2.5 seconds) may end a sentence.
    Commas, clauses, short pauses and practice-length limits never split a
    natural sentence; overly long unpunctuated speech is a safety exception.
    """
    if not words:
        return []
    _validate_words(words, duration)
    boundaries = _unit_boundaries(words)
    n = len(boundaries) - 1
    groups, start_unit = [], 0
    for unit_end in range(1, n + 1):
        end = boundaries[unit_end]
        start = boundaries[start_unit]
        length = words[end-1]['t'] + words[end-1]['d'] - words[start]['t']
        count = end - start
        gap = (words[end]['t'] - words[end-1]['t'] - words[end-1]['d']) if unit_end < n else 0
        sentence_end = _is_sentence_end(words[end-1])
        natural_pause = gap >= MIN_NATURAL_PAUSE
        if unit_end == n or sentence_end or natural_pause:
            groups.append((start_unit, unit_end))
            start_unit = unit_end
        elif (length > MAX_SENTENCE_DURATION or count > MAX_SENTENCE_WORDS) and unit_end - start_unit > 1:
            # Safety valve for minutes-long unpunctuated speech. Cut before the
            # current protected unit; never force a cut through joinNext audio.
            groups.append((start_unit, unit_end - 1))
            start_unit = unit_end - 1
    return groups


def _chunk_sentence(words, max_duration=MAX_CHUNK_DURATION, max_words=MAX_CHUNK_WORDS):
    """Split one natural sentence into playable chunks, without crossing its ends."""
    boundaries = _unit_boundaries(words)
    n = len(boundaries) - 1
    cost, previous = [float('inf')] * (n + 1), [None] * (n + 1)
    cost[0] = 0
    for unit_end in range(1, n+1):
        end = boundaries[unit_end]
        for unit_start in range(unit_end-1, -1, -1):
            start = boundaries[unit_start]
            length = words[end-1]['t'] + words[end-1]['d'] - words[start]['t']
            count = end - start
            if unit_start < unit_end-1 and (length > max_duration or count > max_words):
                break
            value = cost[unit_start] + 6 + max(0, 3-length)*1.5 + max(0, length-8)**2*.7 + max(0, count-20)*.7 + _boundary(words, end)
            if value < cost[unit_end]:
                cost[unit_end], previous[unit_end] = value, unit_start
    ranges, cursor = [], n
    while cursor:
        start = previous[cursor]
        if start is None:
            raise ValueError('No valid segmentation path')
        ranges.append((boundaries[start], boundaries[cursor])); cursor = start
    return [words[start:end] for start, end in reversed(ranges)]


def _sentence_record(group):
    return {'text': ' '.join(w['w'] for w in group),
            'start': float(round(group[0]['t'], 6)), 'end': float(round(group[-1]['t'] + group[-1]['d'], 6)),
            'words': [{'w': w['w'], 't': float(round(w['t'], 6)), 'd': float(round(w['d'], 6))} for w in group],
            'timing': 'estimated' if any(w.get('timing') == 'estimated' for w in group) else 'aligned' if all(w.get('timing') == 'aligned' for w in group) else 'recognized',
            'needsReview': any(w.get('review', False) for w in group)}


def segment_words(words, duration):
    """Return practice chunks carrying their natural-sentence identity.

    Every accepted word occurs exactly once. Long natural sentences may span
    several playable chunks, but all chunks retain the same sentenceIndex.
    """
    if not words:
        return []
    _validate_words(words, duration)
    sentences = []
    for sentence_index, (start_unit, end_unit) in enumerate(group_natural_sentences(words, duration)):
        boundaries = _unit_boundaries(words)
        group = words[boundaries[start_unit]:boundaries[end_unit]]
        chunks = _chunk_sentence(group)
        sentence_length = group[-1]['t'] + group[-1]['d'] - group[0]['t']
        safety_split = False
        if boundaries[end_unit] < len(words):
            following = words[boundaries[end_unit]]
            gap = following['t'] - group[-1]['t'] - group[-1]['d']
            safety_split = not _is_sentence_end(group[-1]) and gap < MIN_NATURAL_PAUSE
        sentence_review = safety_split or sentence_length > MAX_SENTENCE_DURATION or len(group) > MAX_SENTENCE_WORDS
        for part, chunk in enumerate(chunks, 1):
            record = _sentence_record(chunk)
            record.update({
                'sentenceIndex': sentence_index,
                'sentencePart': part,
                'sentencePartCount': len(chunks),
                'needsReview': record['needsReview'] or sentence_review
                    or len(chunk) > MAX_CHUNK_WORDS
                    or chunk[-1]['t'] + chunk[-1]['d'] - chunk[0]['t'] > MAX_CHUNK_DURATION,
            })
            sentences.append(record)
    return sentences


def extend_sentence_tails(sentences, samples):
    """Include a bounded audible word release after the last measured word.

    Forced alignment and Whisper word ends stop at the last phoneme they matched,
    which can leave the final consonant's release or vowel decay outside the
    sentence. Use the bundled Silero VAD on the decoded samples to find where
    that speech actually stops. Never cross the next sentence's start here; the
    player adds its own small tail padding because continuous speech can make
    the next sentence start immediately after the measured word end.
    """
    if not sentences or not len(samples):
        return sentences
    import numpy as np
    if not np.any(samples):
        return sentences
    try:
        from faster_whisper.vad import VadOptions, get_speech_timestamps
        regions = [(part['start'] / SAMPLE_RATE, part['end'] / SAMPLE_RATE) for part in
                   get_speech_timestamps(samples, VadOptions(threshold=.4, min_silence_duration_ms=120,
                                                             speech_pad_ms=0, min_speech_duration_ms=0))]
    except Exception:
        # Tail refinement is best effort; the original measured boundaries stay usable.
        return sentences
    duration = len(samples) / SAMPLE_RATE
    result, cursor = [], 0
    for index, sentence in enumerate(sentences):
        adjusted = dict(sentence)
        end = sentence['end']
        ceiling = min(duration, sentences[index + 1]['start']) if index + 1 < len(sentences) else duration
        limit = min(ceiling, end + MAX_SPEECH_TAIL)
        if limit > end:
            while cursor < len(regions) and regions[cursor][1] <= end:
                cursor += 1
            if cursor < len(regions):
                begin, finish = regions[cursor]
                if begin <= end + .06 and finish > end:
                    tail_end = min(finish, limit)
                    if tail_end > end + .005:
                        adjusted['end'] = float(round(tail_end, 6))
        result.append(adjusted)
    return result


def repair_boundary(samples, previous, word, before, recognize):
    """Re-measure a conflicting pair together; do not guess a large overlap away."""
    left = max(before, min(previous['t'], word['t']) - .3)
    right = min(len(samples)/SAMPLE_RATE, max(previous['t']+previous['d'], word['t']+word['d']) + .3)
    chunk = samples[round(left*SAMPLE_RATE):round(right*SAMPLE_RATE)]
    try:
        measured = align_words(chunk, previous['w'] + ' ' + word['w'])
    except AlignmentUnavailable:
        raise
    except (ValueError, RuntimeError):
        candidates = recognize(chunk)
        measured = []
        for a, b in zip(candidates, candidates[1:]):
            if _letters(a['w']) == _letters(previous['w']) and _letters(b['w']) == _letters(word['w']):
                measured = [a, b]; break
    if (len(measured) != 2 or measured[0]['t']+measured[0]['d'] > measured[1]['t']
            or any(not math.isfinite(w[k]) for w in measured for k in ('t', 'd'))
            or any(w['d'] <= 0 or w['t'] < 0 or w['t']+w['d'] > right-left for w in measured)):
        # Keep the uncertain pair in ONE practice segment, covering its full audio.
        # Internal highlighting is explicitly estimated; never expose a cut through it.
        end = max(previous['t']+previous['d'], word['t']+word['d'])
        previous['t'] = max(before, min(previous['t'], word['t']))
        if end <= previous['t']:
            raise ValueError('Conflicting words have no valid audio range')
        boundary = (previous['t']+end)/2
        previous['d'] = boundary-previous['t']
        word['t'], word['d'] = boundary, end-boundary
        previous['joinNext'] = True
        previous['timing'] = word['timing'] = 'estimated'
        previous['review'] = word['review'] = True
        return
    for target, replacement in zip((previous, word), measured):
        target['t'], target['d'] = replacement['t']+left, replacement['d']
        target['timing'] = replacement.get('timing', 'recognized')
        target['review'] = True


def process_audio(path, cues, recognize):
    from faster_whisper.audio import decode_audio
    samples = decode_audio(path, sampling_rate=SAMPLE_RATE)
    duration = len(samples) / SAMPLE_RATE
    if duration < .1:
        raise RuntimeError('音频过短，无法生成练习片段。')
    windows = cue_windows(cues, duration) if cues else []
    # Empty caption coverage falls back to transcription for the entire audio.
    if not windows:
        windows = [(s, min(s+24, duration), None) for s in range(0, math.ceil(duration), 24)]
    words, fallback, low_confidence, boundary_repairs, minor_repairs, stitched = [], 0, 0, 0, 0, 0
    for window_index, (left, right, text) in enumerate(windows):
        report('aligning', completedWindows=window_index, totalWindows=len(windows), percent=window_index/len(windows)*100)
        begin, finish = max(0., left-.35), min(duration, right+.35)
        chunk = samples[round(begin*SAMPLE_RATE):round(finish*SAMPLE_RATE)]
        recognized = False
        try:
            if text is None or repeated_caption(text):
                raise ValueError('No usable subtitle')
            local = align_words(chunk, text)
            if any(not left <= w['t'] + begin + w['d']/2 < right for w in local):
                raise ValueError('Subtitle crosses the audio window')
        except AlignmentUnavailable:
            raise
        except (ValueError, RuntimeError):
            # Caption boundaries often lag the spoken word. Give recognition
            # enough left context to hear its onset, then stitch a measured
            # common suffix/prefix instead of discarding that context's words.
            recognition_begin = max(0., left-1.2)
            recognition_end = min(duration, right+1.2)
            local = [dict(w, t=float(w['t'])+recognition_begin-begin) for w in
                     recognize(samples[round(recognition_begin*SAMPLE_RATE):round(recognition_end*SAMPLE_RATE)])]
            recognized = True; fallback += 1
        anchored = 0
        if recognized and words:
            for count in range(min(12, len(words), len(local)), 0, -1):
                if ([_letters(w['w']) for w in words[-count:]] == [_letters(w['w']) for w in local[:count]]
                        and abs(words[-count]['t'] - (local[0]['t']+begin)) < .8
                        and local[count-1]['t']+begin < words[-1]['t']+words[-1]['d']
                        and local[count-1]['t']+begin+local[count-1]['d'] > words[-1]['t']-(.3 if count > 1 else 0)):
                    del words[-count:]
                    anchored = count; stitched += count
                    break
        for word in local:
            word = dict(word)
            word['t'], word['d'] = float(word['t']), float(word['d'])
            word['t'] += begin
            center = word['t'] + word['d']/2
            if center >= right or (center < left and not anchored) or word['d'] <= 0:
                continue
            if recognized:
                word['timing'] = 'recognized'
                word['review'] = bool(word.get('score', 0) < .5)
                low_confidence += int(word['review'])
            if words and word['t'] < words[-1]['t'] + words[-1]['d']:
                previous = words[-1]
                overlap = previous['t'] + previous['d'] - word['t']
                if _letters(previous['w']) == _letters(word['w']) and overlap > min(previous['d'], word['d']) * .5:
                    # The same acoustic word can be recognized on both sides of a window.
                    previous['d'] = max(previous['t']+previous['d'], word['t']+word['d'])-previous['t']
                    continue
                boundary = (previous['t'] + previous['d'] + word['t']) / 2
                finish = word['t'] + word['d']
                if overlap <= .1 and previous['t'] < boundary < finish:
                    previous['d'] = boundary - previous['t']
                    word['t'], word['d'] = boundary, finish-boundary
                    if overlap > .005:
                        previous['review'] = word['review'] = True
                        minor_repairs += 1
                else:
                    boundary_repairs += 1
                    repair_boundary(samples, previous, word,
                                    words[-2]['t']+words[-2]['d'] if len(words)>1 else 0, recognize)
            words.append(word)
    report('aligning', completedWindows=len(windows), totalWindows=len(windows), percent=100)
    if not words:
        raise RuntimeError('这段音频未识别到可靠的英语讲话，请调整截取范围。')
    sentences = extend_sentence_tails(segment_words(words, duration), samples)
    return {'sentences': sentences, 'source': 'whisper' if not cues else 'subtitles+alignment',
            'segmentationVersion': 2, 'processing': {'alignedWords': sum(w.get('timing') == 'aligned' for w in words),
                                                    'recognizedWindows': fallback,
                                                    'lowConfidenceWords': low_confidence,
                                                    'boundaryRepairs': boundary_repairs,
                                                    'minorBoundaryRepairs': minor_repairs,
                                                    'stitchedWords': stitched,
                                                    'estimatedWords': sum(w.get('timing') == 'estimated' for w in words)}}
