import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('import_images', Path(__file__).resolve().parents[1] / 'scripts/import_images.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ImportTests(unittest.TestCase):
    def test_filter_keeps_wikipedia_commons_and_unresolved_only(self):
        for url in ['https://en.wikipedia.org/wiki/World', 'https://commons.wikimedia.org/wiki/File:Earth.jpg', None]:
            self.assertTrue(module.source_info({'description': {'plain': url or ''}})['eligible'])
        for url in ['https://en.wiktionary.org/wiki/world', 'https://wikipedia.org.evil.example/a']:
            self.assertFalse(module.source_info({'source': {'url': url}})['eligible'])
        self.assertTrue(module.source_info({})['unresolvedSource'])

    def test_article_parentheses_and_embedded_caption(self):
        info = module.source_info({'description': {'markdown': '[Article](https://en.wikipedia.org/wiki/Light_(disambiguation))', 'plain': 'A beam of light.'}})
        self.assertEqual(info['wikipediaUrl'], 'https://en.wikipedia.org/wiki/Light_(disambiguation)')
        self.assertEqual(info['captionText'], 'A beam of light.')
        self.assertIsNone(module.source_info({'description': {'plain': 'https://en.wikipedia.org/wiki/Light'}})['captionText'])

    def test_spaced_sampling_is_bounded_and_unique(self):
        pages = module.sample_pages(257)
        self.assertEqual(pages[:5], [1, 257, 129, 65, 193])
        self.assertEqual(len(pages), 36)
        self.assertEqual(len(set(pages)), 36)
        self.assertEqual(module.sample_pages(1), [1])
        self.assertEqual(set(module.sample_pages(4)), {1, 2, 3, 4})

    def test_retry_timing(self):
        self.assertEqual(module.retry_delay({'Retry-After': '7'}, 0), 7)
        self.assertEqual(module.retry_delay({'X-RateLimit-Reset': '110'}, 0, now=100), 10)
        self.assertEqual(module.retry_delay({}, 2), 8)

    def test_rate_limit_response_is_retried_after_requested_delay(self):
        error = module.urllib.error.HTTPError('https://example.com', 429, 'Rate limited', {'Retry-After': '7'}, None)
        response = io.BytesIO(b'{}')
        client = module.Client('test@example.com')
        with patch.object(module.urllib.request, 'urlopen', side_effect=[error, response]) as request, patch.object(module.time, 'sleep') as sleep:
            self.assertIs(client.request('https://example.com'), response)
            self.assertEqual(request.call_count, 2)
            sleep.assert_called_once_with(7)

    def test_incomplete_response_does_not_become_a_completed_image(self):
        root = Path(__file__).resolve().parents[1] / '.cache/tests'
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as directory:
            file = Path(directory) / 'original.png'
            response = io.BytesIO(b'short')
            response.headers = {'Content-Type': 'image/png', 'Content-Length': '100'}
            with patch.object(module.Client, 'request', return_value=response):
                with self.assertRaisesRegex(ValueError, 'Incomplete download'):
                    module.Client('test@example.com').download('https://example.com', file)
            self.assertFalse(file.exists())

    def test_interrupted_download_resumes_without_overwriting_completed_assets(self):
        root = Path(__file__).resolve().parents[1] / '.cache/tests'
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as directory:
            file = Path(directory) / 'original.png'
            file.with_suffix('.png.part').write_bytes(b'partial')
            client = module.Client('test@example.com')
            response = io.BytesIO(b'complete-image')
            response.headers = {'Content-Type': 'image/png', 'Content-Length': '14'}
            with patch.object(client, 'request', return_value=response) as request:
                client.download('https://example.com/image', file)
                self.assertEqual(file.read_bytes(), b'complete-image')
                self.assertFalse(file.with_suffix('.png.part').exists())
                client.download('https://example.com/image', file)
                self.assertEqual(request.call_count, 1)

    def test_preview_uses_actual_bytes_when_cdn_mime_type_is_wrong(self):
        root = Path(__file__).resolve().parents[1] / '.cache/tests'
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as directory:
            file = Path(directory) / 'image.preview'
            payload = b'\xff\xd8\xff\xe0jpeg-payload'
            response = io.BytesIO(payload)
            response.headers = {'Content-Type': 'image/png', 'Content-Length': str(len(payload))}
            client = module.Client('test@example.com')
            with patch.object(client, 'request', return_value=response) as request:
                result = client.download('https://example.com', file)
                self.assertEqual(result.suffix, '.jpg')
                self.assertEqual(client.download('https://example.com', file), result)
                self.assertEqual(request.call_count, 1)

    def test_import_deduplicates_blocks_and_preserves_existing_selection(self):
        root = Path(__file__).resolve().parents[1] / '.cache/tests'
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as directory:
            task_root = Path(directory)
            module.atomic_json(task_root / 'data/selection.json', {'version': 1, 'removed': ['1']})
            block = {'id': 1, 'type': 'Image', 'image': {'src': 'https://example.com/image.png'}}
            client = module.Client('test@example.com')
            def api(endpoint):
                return {'counts': {'contents': 1}} if '?' not in endpoint else {'data': [block, block]}
            with patch.object(module, 'ROOT', task_root), patch.dict(module.os.environ, {'ARENA_CONTACT': 'test@example.com'}), patch.object(module, 'Client', return_value=client), patch.object(client, 'api', side_effect=api), patch.object(module, 'collect_image', return_value={'id': '1', 'unresolvedSource': True}) as collect:
                module.main()
                self.assertEqual(collect.call_count, 1)
                self.assertEqual(len(json.loads((task_root / 'data/catalog.json').read_text())['images']), 1)
                self.assertEqual(json.loads((task_root / 'data/selection.json').read_text())['removed'], ['1'])


if __name__ == '__main__':
    unittest.main()
