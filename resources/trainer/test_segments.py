import unittest
from unittest.mock import patch
import numpy as np
from speech_segments import segment_words, cue_windows, process_audio, repair_boundary, extend_sentence_tails


def timed(text, start=0, step=.4):
    return [{'w': w, 't': start+i*step, 'd': .25, 'timing': 'aligned'} for i,w in enumerate(text.split())]


class SegmentationTests(unittest.TestCase):
    def test_tail_refinement_keeps_audible_release_without_crossing_next_sentence(self):
        sentences = [{'text': 'First.', 'start': .1, 'end': 1.0, 'words': [{'w': 'First.', 't': .1, 'd': .9}]},
                     {'text': 'Second.', 'start': 2.0, 'end': 2.8, 'words': [{'w': 'Second.', 't': 2.0, 'd': .8}]}]
        samples = np.zeros(3 * 16000, dtype=np.float32); samples[0] = .1
        regions = [{'start': 0, 'end': 22400}, {'start': 44800, 'end': 48000}]
        with patch('faster_whisper.vad.get_speech_timestamps', return_value=regions):
            adjusted = extend_sentence_tails(sentences, samples)
        self.assertAlmostEqual(adjusted[0]['end'], 1.4)
        self.assertAlmostEqual(adjusted[1]['end'], 3.0)
        self.assertEqual(sentences[0]['end'], 1.0)
        self.assertEqual(adjusted[0]['words'], sentences[0]['words'])

    def test_tail_refinement_is_bounded_by_next_start_and_maximum_tail(self):
        sentences = [{'text': 'One.', 'start': 0, 'end': 1.0}, {'text': 'Two.', 'start': 1.2, 'end': 1.8}]
        samples = np.zeros(51200, dtype=np.float32); samples[0] = .1
        regions = [{'start': 0, 'end': 51200}]
        with patch('faster_whisper.vad.get_speech_timestamps', return_value=regions):
            adjusted = extend_sentence_tails(sentences, samples)
        self.assertEqual(adjusted[0]['end'], 1.2)
        self.assertEqual(adjusted[1]['end'], 2.6)

    def test_tail_refinement_does_not_touch_an_endpoint_already_in_silence(self):
        sentences = [{'text': 'Done.', 'start': 0, 'end': 1.0}]
        samples = np.zeros(64000, dtype=np.float32); samples[0] = .1
        with patch('faster_whisper.vad.get_speech_timestamps', return_value=[{'start': 0, 'end': 12800}]):
            adjusted = extend_sentence_tails(sentences, samples)
        self.assertEqual(adjusted[0]['end'], 1.0)

    def test_keeps_every_word_once_and_splits_internal_sentence_punctuation(self):
        words=timed('How are you? I am fine. Would you like to come with us?')
        sentences=segment_words(words,10)
        self.assertEqual([s['text'] for s in sentences], ['How are you?', 'I am fine.', 'Would you like to come with us?'])
        self.assertEqual([w['w'] for s in sentences for w in s['words']], [w['w'] for w in words])

    def test_long_unpunctuated_sentence_stays_one_natural_sentence_with_playable_parts(self):
        text='I wanted to call you yesterday but I could not find my phone because I left it at the office when I went home after work'
        words=timed(text,step=.55)
        for w in words[6:]: w['t']+=.9
        sentences=segment_words(words,20)
        self.assertGreater(len(sentences),1)
        self.assertEqual({s['sentenceIndex'] for s in sentences}, {0})
        self.assertEqual([s['sentencePart'] for s in sentences], list(range(1, len(sentences)+1)))
        self.assertTrue(all(s['sentencePartCount']==len(sentences) for s in sentences))
        self.assertEqual(' '.join(s['text'] for s in sentences),text)
        self.assertTrue(all(w['w'] in text for s in sentences for w in s['words']))

    def test_internal_comma_and_pause_do_not_split_a_punctuated_long_sentence(self):
        words = timed('I wanted to call you yesterday, but I could not find my phone because I left it at the office.', step=.6)
        for word in words[6:]:
            word['t'] += .8
        sentences = segment_words(words, 20)
        self.assertEqual({s['sentenceIndex'] for s in sentences}, {0})
        self.assertEqual(' '.join(s['text'] for s in sentences), ' '.join(w['w'] for w in words))
        self.assertEqual([s['sentencePart'] for s in sentences], list(range(1, len(sentences)+1)))

    def test_does_not_split_title_abbreviation_and_independent_sentences_keep_their_identity(self):
        words=timed('Dr. Smith is here.')+timed('Hello everyone.',start=20)
        sentences=segment_words(words,25)
        self.assertEqual([s['text'] for s in sentences], ['Dr. Smith is here.', 'Hello everyone.'])
        self.assertEqual([s['sentenceIndex'] for s in sentences], [0, 1])
        self.assertTrue(all(s['end']-s['start']<3 for s in sentences))

    def test_short_unpunctuated_sentences_use_a_conservative_long_pause_boundary(self):
        words = timed('hello there', 0, .5)+timed('how are you', 3.5, .5)
        sentences = segment_words(words, 6)
        self.assertEqual([s['text'] for s in sentences], ['hello there', 'how are you'])
        self.assertEqual([s['sentenceIndex'] for s in sentences], [0, 1])

    def test_overlong_unpunctuated_speech_has_a_bounded_safety_split(self):
        words = timed(' '.join(['word']*90), step=.5)
        sentences = segment_words(words, 50)
        self.assertGreater(len({s['sentenceIndex'] for s in sentences}), 1)
        self.assertEqual(' '.join(s['text'] for s in sentences), ' '.join(w['w'] for w in words))
        self.assertTrue(any(s['needsReview'] for s in sentences))

    def test_rejects_invalid_timings_instead_of_shaving_words(self):
        for second in [-1, .1, float('nan')]:
            words=timed('Hello there.')
            words[1]['t']=second
            with self.assertRaises(ValueError): segment_words(words,10)

    def test_alignment_rejection_uses_real_recognition_and_flags_low_confidence(self):
        def recognize(samples): return [{'w':'Actual', 't':.2, 'd':.3, 'score':.9}, {'w':'speech.', 't':.6, 'd':.4, 'score':.2}]
        with patch('faster_whisper.audio.decode_audio',return_value=np.zeros(32000,dtype=np.float32)), patch('speech_segments.align_words',side_effect=ValueError('wrong caption')):
            result=process_audio('fixture',[(0,2,'Unrelated subtitle.')],recognize)
        self.assertEqual(result['sentences'][0]['text'],'Actual speech.')
        self.assertEqual(result['sentences'][0]['timing'],'recognized')
        self.assertTrue(result['sentences'][0]['needsReview'])

    def test_windows_bound_cpu_work_and_clip_to_audio(self):
        windows=cue_windows([(-1,2,'Hello.'),(1,3,'Hello.'),(5,100,'Long text.'),(110,120,'Outside.')],90)
        self.assertTrue(all(0<=s<e<=90 and e-s<=28 for s,e,_ in windows))
        self.assertEqual(sum(text=='Hello.' for _,_,text in windows),1)

    def test_repeated_phrases_at_distinct_times_are_not_discarded(self):
        windows = cue_windows([(0,1,'Hello.'),(1,2,'Hello.'),(10,11,'Hello.')],12)
        self.assertEqual(' '.join(text for _,_,text in windows), 'Hello. Hello. Hello.')

    def test_long_clause_is_one_natural_sentence_while_playback_parts_keep_all_words(self):
        text = 'but Jazz musicians took the freedom allowed them by being marginalized to create this amazing expressiveness to the music'
        sentences = segment_words(timed(text, step=.65), 14)
        self.assertGreater(len(sentences), 1)
        self.assertEqual({s['sentenceIndex'] for s in sentences}, {0})
        self.assertEqual(' '.join(s['text'] for s in sentences), text)
        self.assertEqual([s['sentencePart'] for s in sentences], list(range(1, len(sentences)+1)))

    def test_floating_point_touching_words_do_not_trigger_review(self):
        local = [{'w':'One', 't':.1, 'd':.2, 'score':.9}, {'w':'two', 't':.3, 'd':.2, 'score':.9}]
        with patch('faster_whisper.audio.decode_audio',return_value=np.zeros(16000,dtype=np.float32)):
            result = process_audio('fixture', [], lambda _: local)
        self.assertFalse(result['sentences'][0]['needsReview'])
        self.assertEqual(result['processing']['minorBoundaryRepairs'], 0)

    def test_repeated_caption_phrases_are_resolved_from_audio_without_deleting_spoken_repeats(self):
        text = 'We can try We can try again.'
        with patch('faster_whisper.audio.decode_audio',return_value=np.zeros(64000,dtype=np.float32)), patch('speech_segments.align_words') as align:
            result = process_audio('fixture', [(0,4,text)], lambda _: timed(text))
        align.assert_not_called()
        self.assertEqual(' '.join(s['text'] for s in result['sentences']), text)
        self.assertEqual(result['sentences'][0]['timing'], 'recognized')

    def test_recognition_stitches_context_instead_of_losing_a_word_before_the_caption_boundary(self):
        # The caption boundary is late; 'music' is spoken before its next cue.
        old = [{'w':'to','t':.3,'d':.1,'timing':'aligned'}, {'w':'the','t':.6,'d':.25,'timing':'aligned'}]
        actual = [{'w':'to','t':.3,'d':.1,'score':.9}, {'w':'the','t':.45,'d':.1,'score':.9}, {'w':'music.','t':.6,'d':.3,'score':.9}, {'w':'Jazz','t':1.2,'d':.2,'score':.9}]
        with patch('faster_whisper.audio.decode_audio',return_value=np.zeros(32000,dtype=np.float32)), patch('speech_segments.cue_windows',return_value=[(0,1,'to the'),(1,2,'music. Jazz')]), patch('speech_segments.align_words',side_effect=[old, ValueError('mismatch')]):
            result=process_audio('fixture',[(0,2,'caption')],lambda _:actual)
        self.assertEqual(' '.join(s['text'] for s in result['sentences']),'to the music. Jazz')
        self.assertEqual(result['processing']['stitchedWords'],2)

    def test_context_stitching_preserves_a_genuine_repeated_word_at_a_later_time(self):
        first = {'w':'Yes.', 't':.2, 'd':.2, 'score':.9}
        repeat = {'w':'Yes.', 't':1.1, 'd':.2, 'score':.9}
        for context in ([repeat], [first, repeat]):
            calls = iter([[first], context])
            with patch('faster_whisper.audio.decode_audio',return_value=np.zeros(32000,dtype=np.float32)), patch('speech_segments.cue_windows',return_value=[(0,1,None),(1,2,None)]):
                result=process_audio('fixture',[(0,2,'caption')],lambda _:next(calls))
            self.assertEqual(' '.join(s['text'] for s in result['sentences']), 'Yes. Yes.')
            self.assertEqual(len([w for s in result['sentences'] for w in s['words']]),2)

    def test_protected_chains_override_punctuation_pause_and_length_without_merging_prefix(self):
        words = timed('Separate. Uncertain. next last. After.', step=5)
        words[1]['joinNext'] = words[2]['joinNext'] = True
        words[3]['d'] = 6
        words[4]['t'] = 22
        sentences = segment_words(words, 25)
        self.assertEqual([s['text'] for s in sentences], ['Separate.', 'Uncertain. next last.', 'After.'])
        self.assertTrue(sentences[1]['needsReview'])
        many = timed(' '.join(['word']*45))
        for word in many[:-1]: word['joinNext'] = True
        result = segment_words(many, 20)
        self.assertEqual(len(result), 1)
        self.assertEqual(len(result[0]['words']), 45)
        self.assertTrue(result[0]['needsReview'])

    def test_unresolved_pair_covers_union_and_keeps_tiny_durations_positive(self):
        for start, length in [(0, .01), (.2, .4)]:
            a = {'w': 'Hello.', 't': start, 'd': length, 'timing': 'aligned'}
            b = {'w': 'there', 't': start+length/4, 'd': length/2, 'timing': 'recognized'}
            with patch('speech_segments.align_words', side_effect=ValueError('uncertain')):
                repair_boundary(np.zeros(16000, dtype=np.float32), a, b, start, lambda _: [])
            result = segment_words([a, b], 1)
            self.assertEqual(len(result), 1)
            self.assertEqual(result[0]['text'], 'Hello. there')
            self.assertEqual(result[0]['timing'], 'estimated')
            self.assertTrue(result[0]['needsReview'])
            self.assertAlmostEqual(result[0]['start'], start)
            self.assertAlmostEqual(result[0]['end'], start+length)
            self.assertTrue(all(w['d'] > 0 for w in result[0]['words']))

    def test_boundary_recognition_preserves_provenance_and_rejects_out_of_chunk_times(self):
        for invalid in (False, True):
            a, b = timed('One two', start=.2, step=.1)
            candidates = [{'w':'One','t':0,'d':.1}, {'w':'two','t':.15,'d':3 if invalid else .1}]
            with patch('speech_segments.align_words', side_effect=ValueError('uncertain')):
                repair_boundary(np.zeros(16000,dtype=np.float32), a, b, .1, lambda _: candidates)
            self.assertGreaterEqual(a['t'], .1)
            self.assertEqual(a['timing'], 'estimated' if invalid else 'recognized')
            self.assertEqual(b['timing'], a['timing'])
            self.assertLessEqual(b['t']+b['d'], 1)

    def test_process_repairs_consecutive_conflicts_without_losing_or_repeating_words(self):
        local = [{'w':'One.', 't':0, 'd':.5}, {'w':'two', 't':.1, 'd':.5}, {'w':'three', 't':.2, 'd':.6}]
        calls = iter([local, [], []])
        with patch('faster_whisper.audio.decode_audio',return_value=np.zeros(16000,dtype=np.float32)), patch('speech_segments.align_words',side_effect=ValueError('uncertain')):
            result = process_audio('fixture', [], lambda _: next(calls))
        self.assertEqual([s['text'] for s in result['sentences']], ['One. two three'])
        self.assertEqual(result['sentences'][0]['timing'], 'estimated')
        self.assertEqual(result['processing']['boundaryRepairs'], 2)
        words = result['sentences'][0]['words']
        self.assertTrue(all(w['d']>0 and w['t']+w['d']<=1 for w in words))
        self.assertTrue(all(a['t']+a['d']<=b['t']+.000001 for a,b in zip(words,words[1:])))

    def test_small_contained_overlap_is_repaired_without_negative_word_duration(self):
        local = [{'w':'One', 't':0, 'd':.01}, {'w':'two', 't':0, 'd':.001}]
        calls = iter([local, []])
        with patch('faster_whisper.audio.decode_audio',return_value=np.zeros(16000,dtype=np.float32)), patch('speech_segments.align_words',side_effect=ValueError('uncertain')):
            result = process_audio('fixture', [], lambda _: next(calls))
        self.assertEqual(result['sentences'][0]['timing'], 'estimated')
        self.assertTrue(all(w['d']>0 for w in result['sentences'][0]['words']))

if __name__=='__main__': unittest.main()
