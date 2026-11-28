import importlib.util
import json
import io
import contextlib
import types
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import next_round as rounds


class RoundTests(unittest.TestCase):
    def test_purge_only_rejected_images_and_scrubs_cache(self):
        cache = Path(__file__).resolve().parents[1] / '.cache/tests'
        cache.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache) as directory:
            root = Path(directory)
            records = [{'id': str(i)} for i in [1, 2]]
            for name, value in [('catalog', {'images': records}), ('selection', {'removed': ['1']})]:
                rounds.base.atomic_json(root / f'data/{name}.json', value)
            rounds.base.atomic_json(root / '.cache/arena/page.json', {'data': records})
            for image_id in [1, 2]:
                for kind in ['originals', 'previews']:
                    file = root / f'assets/{kind}/{image_id}.png'
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_bytes(b'image')
            (root / '.cache/preview-desktop.png').write_bytes(b'screenshot')
            with patch.object(rounds, 'ROOT', root):
                catalog, rejected = rounds.purge_removed()
            self.assertEqual(catalog['images'], [{'id': '2'}])
            self.assertEqual(rejected, {'1'})
            self.assertEqual(json.loads((root / 'data/selection.json').read_text())['removed'], [])
            self.assertEqual(json.loads((root / '.cache/arena/page.json').read_text())['data'], [{'id': '2'}])
            self.assertFalse((root / 'assets/originals/1.png').exists())
            self.assertFalse((root / 'assets/previews/1.png').exists())
            self.assertFalse((root / '.cache/preview-desktop.png').exists())
            self.assertTrue((root / 'assets/originals/2.png').exists())

    def test_wiki_reference_preserves_titles_and_normalizes_mobile_domains(self):
        self.assertEqual(rounds.wiki_reference('https://en.m.wikipedia.org/wiki/History_of_art#Painting'), ('en.wikipedia.org', 'History of art'))
        self.assertEqual(rounds.wiki_reference('https://commons.wikimedia.org/wiki/File:Forest.jpg'), ('commons.wikimedia.org', 'File:Forest.jpg'))
        self.assertIsNone(rounds.wiki_reference('https://example.com/wiki/History'))

    def test_ranking_prefers_requested_subjects_and_penalizes_technical_subjects(self):
        for topic, title in [('art', 'Renaissance painting'), ('nature', 'Alpine landscape and glacier'), ('history', 'Ancient Roman ruins')]:
            scores, matches = rounds.rank_topics({}, {'title': title})
            self.assertGreater(scores[topic], 0)
            self.assertTrue(matches[topic])
        scores, _ = rounds.rank_topics({}, {'title': 'Computer science', 'extract': 'History of programming in the twentieth century'})
        self.assertEqual(scores, {})

    def test_balanced_ranking_is_unique_and_fills_available_pool(self):
        blocks = [{'id': i} for i in range(1, 5)]
        contexts = {'1': {'title': 'Ancient Roman sculpture'}, '2': {'title': 'Forest lake'},
                    '3': {'title': 'Watercolour painting'}, '4': {'title': 'Other'}}
        chosen, _ = rounds.balanced_candidates(blocks, contexts, 3)
        self.assertEqual({block['id'] for block in chosen}, {1, 2, 3})
        all_blocks, _ = rounds.balanced_candidates(blocks, contexts, 4)
        self.assertEqual(len({block['id'] for block in all_blocks}), 4)

    def test_substantial_matches_precede_incidental_historical_mentions(self):
        blocks = [{'id': i} for i in range(1, 5)]
        contexts = {'1': {'title': 'Object', 'categories': ['History']},
                    '2': {'title': 'Alpine lake'}, '3': {'title': 'Forest'}, '4': {'title': 'Painting'}}
        chosen, _ = rounds.balanced_candidates(blocks, contexts, 3)
        self.assertNotIn(1, [block['id'] for block in chosen])

    def test_fresh_pages_prefer_unseen_spread_out_pages(self):
        old = {1, 257, 129, 65, 193}
        pages = rounds.fresh_pages(257, old, limit=36)
        self.assertEqual(len(pages), 36)
        self.assertEqual(len(set(pages)), 36)
        self.assertFalse(old & set(pages))

    def test_random_picks_are_evenly_distributed_in_the_grid(self):
        images = [{'id': i, 'selectionMethod': 'random' if i < 20 else 'focused'} for i in range(200)]
        mixed = rounds.spread_random(images)
        self.assertEqual([i for i, image in enumerate(mixed) if image['selectionMethod'] == 'random'], list(range(9, 200, 10)))
        self.assertEqual({image['id'] for image in mixed}, set(range(200)))
        self.assertEqual(rounds.spread_random([]), [])

    def test_art_landscape_focus_prioritizes_weather_and_art_over_general_history(self):
        blocks = [{'id': i} for i in range(1, 6)]
        contexts = {'1': {'title': 'Medieval history'}, '2': {'title': 'Landscape painting'},
                    '3': {'title': 'Lightning and thunderstorms'}, '4': {'title': 'Glacier and mountain valley'},
                    '5': {'title': 'Software', 'extract': 'A historical computer diagram'}}
        ranked, scores = rounds.focused_candidates(blocks, contexts)
        self.assertEqual({b['id'] for b in ranked[:3]}, {2, 3, 4})
        self.assertGreater(scores['3'][0]['weather'], 0)
        self.assertGreater(scores['4'][0]['landscape'], 0)
        self.assertEqual(len({b['id'] for b in ranked}), 5)

    def test_round_keeps_curation_state_and_fills_exact_random_quota_after_failure(self):
        cache = Path(__file__).resolve().parents[1] / '.cache/tests'
        cache.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache) as directory:
            root = Path(directory)
            originals = [{'id': '10001', 'note': 'keeper'}, {'id': '10002', 'note': 'removed but retained'}]
            rounds.base.atomic_json(root / 'data/catalog.json', {'version': 1, 'images': originals})
            selection = {'version': 1, 'removed': ['10002']}
            rounds.base.atomic_json(root / 'data/selection.json', selection)
            blocks = [{'id': i, 'type': 'Image', 'image': {'src': f'https://example.com/{i}.png'}} for i in range(1, 221)]
            def api(endpoint):
                return {'counts': {'contents': 220}} if '?' not in endpoint else {'data': blocks}
            client = types.SimpleNamespace(api=api)
            contexts = {str(b['id']): {'title': 'Landscape painting', 'metadataRetrieved': True} for b in blocks}
            calls = []
            def collect(client, block):
                calls.append(block['id'])
                if len(calls) == 1:
                    raise OSError('Transient image failure')
                return {'id': str(block['id']), 'unresolvedSource': False}
            args = ['next_round.py', '--keep-removed', '--focus', 'art-landscape', '--random-fraction', '0.1']
            with patch.object(rounds, 'ROOT', root), patch.object(rounds.base, 'ROOT', root), patch.object(sys, 'argv', args), patch.dict(rounds.os.environ, {'ARENA_CONTACT': 'test@example.com'}), patch.object(rounds.base, 'Client', return_value=client), patch.object(rounds, 'fresh_pages', return_value=[1]), patch.object(rounds, 'enrich', return_value=(contexts, [])), patch.object(rounds.base, 'collect_image', side_effect=collect), contextlib.redirect_stdout(io.StringIO()):
                rounds.main()
            catalog = json.loads((root / 'data/catalog.json').read_text())
            new = [i for i in catalog['images'] if i.get('batchId') == catalog['currentBatch']]
            self.assertEqual(catalog['images'][:2], originals)
            self.assertEqual(json.loads((root / 'data/selection.json').read_text()), selection)
            self.assertEqual(len(new), 200)
            self.assertEqual(len({i['id'] for i in new}), 200)
            self.assertEqual(sum(i['selectionMethod'] == 'random' for i in new), 20)
            self.assertEqual(sum(i['selectionMethod'] == 'focused' for i in new), 180)
            self.assertEqual(len(catalog['importReport']['failures']), 1)


if __name__ == '__main__':
    unittest.main()
