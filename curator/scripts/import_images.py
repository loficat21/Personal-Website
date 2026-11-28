"""Bounded, resumable Are.na import. Python standard library only."""
import concurrent.futures
import datetime
import hashlib
import html
import json
import math
import os
from pathlib import Path
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
API = 'https://api.are.na/v3'
CHANNEL = 'wiki-poetics'
TARGET = 200
PER_PAGE = 24


def detected_extension(file):
    with file.open('rb') as stream:
        head = stream.read(32)
    if head.startswith(b'\x89PNG\r\n\x1a\n'):
        return '.png'
    if head.startswith(b'\xff\xd8\xff'):
        return '.jpg'
    if head.startswith((b'GIF87a', b'GIF89a')):
        return '.gif'
    if head.startswith(b'RIFF') and head[8:12] == b'WEBP':
        return '.webp'
    if head[4:8] == b'ftyp' and b'avif' in head:
        return '.avif'
    return None


def atomic_json(file, value):
    file.parent.mkdir(parents=True, exist_ok=True)
    temporary = file.with_suffix(file.suffix + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')
    temporary.replace(file)


def retry_delay(headers, attempt, now=None):
    now = time.time() if now is None else now
    retry = headers.get('Retry-After', '')
    if retry.isdigit():
        return max(1, int(retry))
    try:
        from email.utils import parsedate_to_datetime
        if retry:
            return max(1, parsedate_to_datetime(retry).timestamp() - now)
    except (ValueError, TypeError):
        pass
    try:
        return max(1, float(headers['X-RateLimit-Reset']) - now)
    except (KeyError, ValueError):
        return min(30, 2 ** (attempt + 1))


class Client:
    def __init__(self, contact):
        self.headers = {'User-Agent': f'WikiPoeticsCurator/1.0 (+{contact})'}
        self.last_api = 0

    def request(self, url):
        for attempt in range(5):
            if url.startswith(API):
                time.sleep(max(0, 2.1 - (time.monotonic() - self.last_api)))
                self.last_api = time.monotonic()
            try:
                request = urllib.request.Request(url, headers=self.headers)
                return urllib.request.urlopen(request, timeout=60)
            except urllib.error.HTTPError as error:
                if error.code not in (429, 500, 502, 503, 504) or attempt == 4:
                    raise
                delay = retry_delay(error.headers, attempt)
                print(f'Request paused for {delay:.0f}s (HTTP {error.code}).', flush=True)
                time.sleep(delay)
            except (urllib.error.URLError, TimeoutError):
                if attempt == 4:
                    raise
                time.sleep(2 ** (attempt + 1))

    def api(self, endpoint):
        file = ROOT / '.cache/arena' / (hashlib.sha256(endpoint.encode()).hexdigest() + '.json')
        if file.exists():
            return json.loads(file.read_text())
        with self.request(API + endpoint) as response:
            result = json.load(response)
        atomic_json(file, result)
        return result

    def download(self, url, file):
        preview = file.suffix == '.preview'
        if preview:
            for existing in file.parent.glob(file.stem + '.*'):
                if existing.suffix in ('.png', '.jpg', '.gif', '.webp', '.avif', '.svg') and existing.stat().st_size:
                    actual = detected_extension(existing)
                    if actual and actual != existing.suffix:
                        corrected = existing.with_suffix(actual)
                        existing.replace(corrected)
                        return corrected
                    return existing
        if file.exists() and file.stat().st_size:
            return file
        file.parent.mkdir(parents=True, exist_ok=True)
        temporary = file.with_suffix(file.suffix + '.part')
        with self.request(url) as response:
            content_type = response.headers.get('Content-Type', '')
            if not content_type.startswith('image/'):
                raise ValueError(f'Expected image response, received {content_type}')
            if preview:
                extension = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif', 'image/svg+xml': '.svg'}.get(content_type.split(';')[0])
                if not extension:
                    raise ValueError(f'Unsupported preview type: {content_type}')
                file = file.with_suffix(extension)
            expected = response.headers.get('Content-Length')
            written = 0
            with temporary.open('wb') as output:
                while chunk := response.read(128 * 1024):
                    output.write(chunk)
                    written += len(chunk)
            if not written or (expected and written != int(expected)):
                raise ValueError('Incomplete download')
            # The resizing CDN sometimes reports the original MIME type for JPEG output.
            if preview:
                file = file.with_suffix(detected_extension(temporary) or file.suffix)
        temporary.replace(file)
        return file


def sample_pages(total, limit=36):
    """Cover the endpoints and then bisect largest gaps; never enumerate a channel."""
    result = [1]
    if total > 1:
        result.append(total)
    while len(result) < min(total, limit):
        ordered = sorted(result)
        left, right = max(zip(ordered, ordered[1:]), key=lambda pair: pair[1] - pair[0])
        if right - left < 2:
            break
        result.append((left + right) // 2)
    return result


def source_info(block):
    description = block.get('description') or {}
    if not isinstance(description, dict):
        description = {'plain': str(description)}
    texts = [description.get(key) or '' for key in ('markdown', 'plain', 'html')]
    texts += [str(block.get('title') or ''), (block.get('source') or {}).get('url') or '']
    urls = []
    for text in texts:
        for raw in re.findall(r'https?://[^\s<>"\[\]]+', text):
            url = html.unescape(raw.rstrip('.,;'))
            # Drop Markdown/wrapping parentheses, but retain parentheses in article titles.
            while url.endswith(')') and url.count(')') > url.count('('):
                url = url[:-1]
            if url not in urls:
                urls.append(url)
    wikipedia = []
    commons = []
    for url in urls:
        host = (urllib.parse.urlparse(url).hostname or '').lower()
        if host == 'wikipedia.org' or host.endswith('.wikipedia.org'):
            wikipedia.append(url)
        elif host == 'commons.wikimedia.org':
            commons.append(url)
    eligible = bool(wikipedia or commons) or not urls
    plain = description.get('plain') or ''
    # Descriptions often contain only an article URL, not a caption.
    remainder = re.sub(r'https?://\S+', '', plain).strip(' \n\t()[]')
    return {'eligible': eligible, 'sourceUrls': urls, 'wikipediaUrl': next(iter(wikipedia), None),
            'commonsUrl': next(iter(commons), None), 'unresolvedSource': not (wikipedia or commons),
            'captionText': plain if remainder else None, 'captionEmbedded': True}


def collect_image(client, block):
    image = block['image']
    image_id = str(block['id'])
    extension = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif',
                 'image/webp': '.webp', 'image/avif': '.avif', 'image/svg+xml': '.svg'}.get(image.get('content_type'))
    if not extension:
        extension = Path(urllib.parse.urlparse(image['src']).path).suffix.lower()
    if extension not in ('.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg'):
        raise ValueError('Unsupported image format')
    original = f'assets/originals/{image_id}{extension}'
    client.download(image['src'], ROOT / original)
    preview_url = (image.get('small') or {}).get('src') or image['src']
    preview = original
    if preview_url != image['src']:
        preview = str(client.download(preview_url, ROOT / f'assets/previews/{image_id}.preview').relative_to(ROOT))
    info = source_info(block)
    info.pop('eligible')
    return {'id': image_id, 'imagePath': '/' + original, 'previewPath': '/' + preview,
            'width': image.get('width'), 'height': image.get('height'),
            'title': block.get('title'), 'arenaUrl': f'https://www.are.na/block/{image_id}',
            **info, 'originalMetadata': block}


def main():
    contact = os.environ.get('ARENA_CONTACT', '').strip()
    if not contact or '\n' in contact or '\r' in contact:
        sys.exit('Set ARENA_CONTACT to a contact email or URL before importing.')
    client = Client(contact)
    catalog_file = ROOT / 'data/catalog.json'
    catalog = json.loads(catalog_file.read_text()) if catalog_file.exists() else {'version': 1, 'channel': f'https://www.are.na/chaski-_/{CHANNEL}', 'images': []}
    images = {str(image['id']): image for image in catalog['images']}
    failures = []
    rejected_file = ROOT / 'data/rejected-ids.json'
    rejected = set(json.loads(rejected_file.read_text())) if rejected_file.exists() else set()
    checked = set(images) | rejected
    channel = client.api(f'/channels/{CHANNEL}')
    total = channel['counts']['contents']
    pages = sample_pages(math.ceil(total / PER_PAGE))
    print(f'Sampling up to {len(pages)} spaced batches from {total} blocks; target {TARGET} images.', flush=True)
    # Reuse completed assets, repair missing files, and reconcile CDN format labels.
    for record in list(images.values()):
        try:
            images[record['id']] = {**record, **collect_image(client, record['originalMetadata'])}
        except Exception as error:
            failures.append({'id': record['id'], 'error': str(error)})
            del images[record['id']]
            checked.discard(record['id'])
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for page in pages:
            if len(images) >= TARGET:
                break
            result = client.api(f'/channels/{CHANNEL}/contents?per={PER_PAGE}&page={page}&sort=position_desc')
            candidates = []
            for block in result['data']:
                image_id = str(block['id'])
                if image_id in checked:
                    continue
                checked.add(image_id)
                if block.get('type') == 'Image' and (block.get('image') or {}).get('src') and source_info(block)['eligible']:
                    candidates.append(block)
            candidates = candidates[:TARGET - len(images)]
            futures = [(block, pool.submit(collect_image, client, block)) for block in candidates]
            for block, future in futures:
                try:
                    record = future.result()
                    images[record['id']] = record
                    catalog['images'] = list(images.values())
                    atomic_json(catalog_file, catalog)
                except Exception as error:
                    failures.append({'id': str(block['id']), 'error': str(error)})
                    print(f"Skipped {block['id']}: {error}", flush=True)
            print(f'Batch page {page}: {len(images)}/{TARGET} images saved.', flush=True)
    report = {'target': TARGET, 'saved': len(images), 'shortfall': max(0, TARGET - len(images)),
              'unresolvedSources': sum(image['unresolvedSource'] for image in images.values()),
              'failures': failures, 'completedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}
    catalog.update({'images': list(images.values()), 'importReport': report})
    atomic_json(catalog_file, catalog)
    atomic_json(ROOT / 'data/import-report.json', report)
    print(json.dumps(report, indent=2), flush=True)


if __name__ == '__main__':
    main()
