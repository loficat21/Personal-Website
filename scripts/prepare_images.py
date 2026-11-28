"""Publish just the curated images and their associated Wikimedia links for the personal website."""
import json
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]


def source_url(image):
    for key in ['wikipediaUrl', 'commonsUrl']:
        url = image.get(key)
        if not url:
            continue
        parsed = urlparse(url)
        host = (parsed.hostname or '').lower()
        if parsed.scheme == 'https' and (host == 'wikipedia.org' or host.endswith('.wikipedia.org') or host == 'commons.wikimedia.org'):
            return url
    return None


def main():
    catalog = json.loads((ROOT / 'data/catalog.json').read_text())
    selection = json.loads((ROOT / 'data/selection.json').read_text())
    removed = set(selection['removed'])
    images = []
    for image in catalog['images']:
        url = source_url(image)
        if not url or image['id'] in removed:
            continue
        images.append({'id': image['id'], 'src': image['imagePath'], 'preview': image['previewPath'],
                       'href': url, 'width': image.get('width'), 'height': image.get('height'),
                       'title': image.get('sourceContext', {}).get('title') or image.get('title') or 'A Wikipedia image'})
    target = ROOT / 'public/images.json'
    temporary = target.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(images, ensure_ascii=False, indent=2) + '\n')
    temporary.replace(target)
    print(f'Prepared {len(images)} linked images for the personal website.')


if __name__ == '__main__':
    main()
