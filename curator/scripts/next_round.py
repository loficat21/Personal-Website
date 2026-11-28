"""Permanently prune rejected assets, then prepare a distinct, topic-biased curation round."""
import collections
import argparse
import concurrent.futures
import datetime
import hashlib
import html
import json
import math
import os
from pathlib import Path
import re
import random
import sys
import time
import urllib.parse

import import_images as base

ROOT = base.ROOT
TOPICS = {
    'history': r'history|historical|historic|ancient|medieval|archaeolog\w*|antiquity|prehistor\w*|civilization|civilisation|dynasty|empire|imperial|roman|byzantine|egyptian|mesopotami\w*|renaissance|centur(?:y|ies)|bronze age|iron age|ruins?|castle|fortress|monument|heritage|manuscript|artifact|artefact|cartograph\w*|expedition|revolution|battle|warfare|world war|royal|colonial|indigenous|traditional',
    'nature': r'landscape|nature|natural|mountains?|alpine|alps|himalay\w*|geograph\w*|geolog\w*|glacier|valley|valleys|rivers?|lakes?|oceans?|seas?|coast\w*|islands?|forests?|woodland|trees?|plants?|botan\w*|flowers?|flora|fauna|wildlife|animals?|birds?|mammal\w*|insects?|butterfl\w*|reef|coral|desert|volcano\w*|waterfall|canyon|cave|wetland|savanna|tundra|ecolog\w*|ecosystem|national park|habitat|species|fung\w*|mushroom|aurora|rainbow|meteorolog\w*|clouds?|sky|astronom\w*|nebula|galax\w*',
    'art': r'arts?|artwork|artist|artistic|paintings?|painter|sculpt\w*|fresco|mural|mosaic|engraving|etching|lithograph|woodcut|illustrat\w*|drawings?|watercolou?r|calligraph\w*|ceramic\w*|pottery|porcelain|tapestry|textile|weaving|embroidery|architecture|architectural|cathedral|temple|mosque|monastery|stained glass|museum|gallery|galleries|surreal\w*|impressionis\w*|cubis\w*|baroque|romanticism|aesthetic\w*|photograph\w*|decorative|ornament',
}
PATTERNS = {name: re.compile(r'\b(?:' + pattern + r')\b', re.I) for name, pattern in TOPICS.items()}
OFF_TOPIC = re.compile(r'\b(?:software|programming|algorithms?|mathematics|mathematical|computing|computer science|video games?|medical|disease)\b', re.I)
FOCUS_PATTERNS = {
    'landscape': re.compile(r'\b(?:landscapes?|seascapes?|scenery|scenic|panorama|mountains?|alpine|alps|himalay\w*|glaciers?|valleys?|cliffs?|canyons?|deserts?|dunes?|national parks?|coast\w*|shores?|beaches?|oceans?|seas?|rivers?|lakes?|waterfalls?|forests?|woodlands?|wetlands?|grasslands?|terrain|islands?|peninsulas?|icebergs?|volcano\w*|geolog\w*|caves?)\b', re.I),
    'weather': re.compile(r'\b(?:weather|meteorolog\w*|atmospheric|lightning|thunderstorms?|thunder|cloud\w*|rainbows?|auroras?|halos?|sundogs?|rain|rainfall|snow|snowfall|fogs?|mist|tornado\w*|typhoons?|cyclones?|hurricanes?|storms?|blizzards?|frost|hail|virga|sunrise|sunset|iridescen\w*|noctilucent|optical phenomen\w*)\b', re.I),
}


def load(file, default):
    return json.loads(file.read_text()) if file.exists() else default


def purge_removed():
    catalog_file = ROOT / 'data/catalog.json'
    selection_file = ROOT / 'data/selection.json'
    rejected_file = ROOT / 'data/rejected-ids.json'
    catalog = load(catalog_file, {'version': 1, 'images': []})
    selection = load(selection_file, {'version': 1, 'removed': []})
    removed = set(map(str, selection['removed']))
    rejected = set(map(str, load(rejected_file, []))) | removed
    base.atomic_json(rejected_file, sorted(rejected))
    deleted = 0
    for image_id in removed:
        if not image_id.isdigit():
            raise ValueError('Invalid image ID in selection')
        # Only delete image assets belonging to the explicitly rejected IDs.
        for directory in ['assets/originals', 'assets/previews']:
            for file in (ROOT / directory).glob(image_id + '.*'):
                file.unlink()
                deleted += 1
    # Remove the rejected metadata from cached source pages as well.
    for file in (ROOT / '.cache/arena').glob('*.json'):
        cached = load(file, {})
        changed = False
        for key in ['data', 'contents']:
            if isinstance(cached.get(key), list):
                clean = [item for item in cached[key] if str(item.get('id')) not in rejected]
                changed |= len(clean) != len(cached[key])
                cached[key] = clean
        if changed:
            base.atomic_json(file, cached)
    if removed:
        # Prior QA screenshots contain miniature copies of the rejected images.
        for file in (ROOT / '.cache').glob('preview-*.png'):
            file.unlink()
    before = len(catalog['images'])
    catalog['images'] = [image for image in catalog['images'] if str(image['id']) not in rejected]
    base.atomic_json(catalog_file, catalog)
    selection['removed'] = []
    base.atomic_json(selection_file, selection)
    print(f'Permanently removed {before - len(catalog["images"])} rejected images ({deleted} asset files). Kept {len(catalog["images"])} images.', flush=True)
    return catalog, rejected


def wiki_reference(url):
    if not url:
        return None
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or '').lower().replace('.m.wikipedia.org', '.wikipedia.org')
    if host != 'commons.wikimedia.org' and not host.endswith('.wikipedia.org'):
        return None
    title = urllib.parse.unquote(parsed.path.split('/wiki/', 1)[1]) if '/wiki/' in parsed.path else urllib.parse.parse_qs(parsed.query).get('title', [''])[0]
    return (host, title.replace('_', ' ')) if title else None


def plain(value):
    return html.unescape(re.sub('<[^>]+>', ' ', str(value or '')))


def enrich(client, blocks):
    groups = collections.defaultdict(set)
    refs = {}
    for block in blocks:
        info = base.source_info(block)
        ref = wiki_reference(info['wikipediaUrl'] or info['commonsUrl'])
        if ref:
            refs[str(block['id'])] = ref
            groups[ref[0]].add(ref[1])
    contexts = {}
    errors = []
    for host, titles in sorted(groups.items()):
        titles = sorted(titles)
        for offset in range(0, len(titles), 20):
            batch = titles[offset:offset + 20]
            params = {'action': 'query', 'format': 'json', 'formatversion': '2', 'redirects': '1',
                      'titles': '|'.join(batch), 'prop': 'categories|extracts|pageterms',
                      'cllimit': 'max', 'clshow': '!hidden', 'exintro': '1', 'explaintext': '1',
                      'exchars': '1800', 'exlimit': '20', 'wbptterms': 'description'}
            if host == 'commons.wikimedia.org':
                params.update({'prop': 'categories|imageinfo', 'iiprop': 'extmetadata',
                               'iiextmetadatafilter': 'ImageDescription|ObjectName|Categories|Artist|DateTimeOriginal'})
            url = f'https://{host}/w/api.php?' + urllib.parse.urlencode(params)
            file = ROOT / '.cache/wiki' / (hashlib.sha256(url.encode()).hexdigest() + '.json')
            try:
                if file.exists():
                    response = load(file, {})
                else:
                    with client.request(url) as stream:
                        response = json.load(stream)
                    if 'error' in response:
                        raise ValueError(response['error'])
                    base.atomic_json(file, response)
                    time.sleep(.35)
                query = response.get('query', {})
                aliases = {item['from']: item['to'] for key in ['normalized', 'redirects'] for item in query.get(key, [])}
                pages = {page['title']: page for page in query.get('pages', [])}
                for requested in batch:
                    title = requested
                    for _ in range(8):
                        if title not in aliases:
                            break
                        title = aliases[title]
                    page = pages.get(title, {})
                    metadata = ((page.get('imageinfo') or [{}])[0]).get('extmetadata', {})
                    categories = [item['title'].removeprefix('Category:') for item in page.get('categories', [])]
                    categories += (metadata.get('Categories', {}).get('value') or '').split('|')
                    contexts[(host, requested)] = {
                        'title': page.get('title') or requested,
                        'description': ' '.join(page.get('terms', {}).get('description', [])),
                        'extract': plain(page.get('extract') or metadata.get('ImageDescription', {}).get('value')),
                        'categories': categories,
                        'objectName': plain(metadata.get('ObjectName', {}).get('value')),
                        'sourceUrl': f'https://{host}/wiki/' + urllib.parse.quote(title.replace(' ', '_'), safe=':/'),
                        'metadataRetrieved': bool(page) and not page.get('missing', False),
                    }
                print(f'Examined {host} article metadata: {min(offset + 20, len(titles))}/{len(titles)}.', flush=True)
            except Exception as error:
                errors.append({'host': host, 'error': str(error)})
                print(f'Article metadata unavailable for a batch on {host}: {error}', flush=True)
    return {image_id: contexts.get(ref, {'title': ref[1], 'metadataRetrieved': False}) for image_id, ref in refs.items()}, errors


def rank_topics(block, context, focus='balanced'):
    description = block.get('description') or {}
    if not isinstance(description, dict):
        description = {'plain': str(description)}
    fields = [(context.get('title', '') + ' ' + context.get('objectName', ''), 5),
              (context.get('description', ''), 4), (' '.join(context.get('categories', [])), 2),
              (context.get('extract', '') + ' ' + (description.get('plain') or ''), 1)]
    scores = {}
    matches = {}
    patterns = {**PATTERNS, **FOCUS_PATTERNS} if focus == 'art-landscape' else PATTERNS
    for topic, pattern in patterns.items():
        score = 0
        evidence = set()
        for text, weight in fields:
            words = {match.group().lower() for match in pattern.finditer(text)}
            score += min(len(words), 6) * weight
            evidence |= words
        # Broad historical mentions should not turn a technical article into a preferred subject.
        primary = context.get('title', '') + ' ' + context.get('description', '')
        if OFF_TOPIC.search(primary):
            score -= 15
        if score > 0:
            scores[topic] = score
            matches[topic] = sorted(evidence)
    return scores, matches


def fresh_pages(total, visited, limit=36):
    """Choose a bounded, spread-out set of pages, preferring pages never sampled before."""
    order = base.sample_pages(total, limit=total)
    return ([page for page in order if page not in visited] + [page for page in order if page in visited])[:limit]


def focused_candidates(blocks, contexts):
    rankings = {str(block['id']): rank_topics(block, contexts.get(str(block['id']), {}), 'art-landscape') for block in blocks}
    def score(block, topic):
        scores = rankings[str(block['id'])][0]
        if topic == 'landscape_weather':
            return max(scores.get('landscape', 0), 1.5 * scores.get('weather', 0))
        return scores.get(topic, 0)
    chosen = []
    seen = set()
    # Favor art and scenes/weather four times out of five; broader nature remains a secondary pool.
    schedule = ['art', 'landscape_weather', 'art', 'landscape_weather', 'nature']
    for minimum in [3, 1]:
        pools = {topic: sorted([block for block in blocks if score(block, topic) >= minimum],
                               key=lambda block: (-score(block, topic), str(block['id']))) for topic in set(schedule)}
        while True:
            progress = False
            for topic in schedule:
                pool = pools[topic]
                while pool and str(pool[0]['id']) in seen:
                    pool.pop(0)
                if pool:
                    block = pool.pop(0)
                    chosen.append(block)
                    seen.add(str(block['id']))
                    progress = True
            if not progress:
                break
    chosen.extend(block for block in blocks if str(block['id']) not in seen)
    return chosen, rankings


def spread_random(images):
    """Disperse the random picks throughout the grid instead of putting them in one cluster."""
    random_images = [image for image in images if image.get('selectionMethod') == 'random']
    focused = iter(image for image in images if image.get('selectionMethod') != 'random')
    chance = iter(random_images)
    total = len(images)
    count = len(random_images)
    return [next(chance) if (index + 1) * count // total > index * count // total else next(focused) for index in range(total)]


def balanced_candidates(blocks, contexts, count):
    rankings = {}
    for block in blocks:
        scores, matches = rank_topics(block, contexts.get(str(block['id']), {}))
        rankings[str(block['id'])] = (scores, matches)
    chosen = []
    seen = set()
    # Exhaust substantial matches before using incidental mentions to fill a subject quota.
    for minimum in [3, 1]:
        pools = {topic: sorted([block for block in blocks if rankings[str(block['id'])][0].get(topic, 0) >= minimum],
                               key=lambda block: (-rankings[str(block['id'])][0][topic], str(block['id']))) for topic in TOPICS}
        while len(chosen) < count:
            progress = False
            for topic, pool in pools.items():
                while pool and str(pool[0]['id']) in seen:
                    pool.pop(0)
                if pool and len(chosen) < count:
                    block = pool.pop(0)
                    chosen.append(block)
                    seen.add(str(block['id']))
                    progress = True
            if not progress:
                break
    # If the bounded pool has too few topic matches, let the user judge the remaining images.
    if len(chosen) < count:
        chosen.extend(block for block in blocks if str(block['id']) not in seen)
    return chosen[:count], rankings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--keep-removed', action='store_true', help='Preserve removed files and saved selection state.')
    parser.add_argument('--focus', choices=['balanced', 'art-landscape'], default='balanced')
    parser.add_argument('--random-fraction', type=float, default=0)
    args = parser.parse_args()
    if not 0 <= args.random_fraction <= 1:
        parser.error('--random-fraction must be between 0 and 1')
    contact = os.environ.get('ARENA_CONTACT', '').strip()
    if not contact or '\n' in contact or '\r' in contact:
        sys.exit('Set ARENA_CONTACT to a contact email or URL.')
    if args.keep_removed:
        catalog = load(ROOT / 'data/catalog.json', {'version': 1, 'images': []})
        rejected = set(map(str, load(ROOT / 'data/rejected-ids.json', [])))
        print(f'Preserving all {len(catalog["images"])} existing images and saved curation choices.', flush=True)
    else:
        catalog, rejected = purge_removed()
    state_file = ROOT / 'data/round-state.json'
    state = load(state_file, {'rounds': []})
    if state['rounds'] and not state['rounds'][-1].get('complete'):
        round_state = state['rounds'][-1]
    else:
        round_state = {'id': f'round-{len(state["rounds"]) + 2}', 'baseIds': [image['id'] for image in catalog['images']], 'complete': False,
                       'focus': args.focus, 'randomTarget': round(200 * args.random_fraction), 'randomSeed': random.SystemRandom().randrange(2 ** 53)}
        state['rounds'].append(round_state)
        base.atomic_json(state_file, state)
    round_id = round_state['id']
    images = {str(image['id']): image for image in catalog['images']}
    base_ids = set(round_state['baseIds'])
    added = set(images) - base_ids
    excluded = set(images) | rejected
    client = base.Client(contact)
    channel = client.api(f'/channels/{base.CHANNEL}')
    if 'sampledPages' not in round_state:
        visited = set()
        for file in (ROOT / '.cache/arena').glob('*.json'):
            meta = load(file, {}).get('meta', {})
            if meta.get('per_page') == base.PER_PAGE:
                visited.add(meta.get('current_page'))
        round_state['sampledPages'] = fresh_pages(math.ceil(channel['counts']['contents'] / base.PER_PAGE), visited)
        base.atomic_json(state_file, state)
    pages = round_state['sampledPages']
    candidates = {}
    for page in pages:
        result = client.api(f'/channels/{base.CHANNEL}/contents?per={base.PER_PAGE}&page={page}&sort=position_desc')
        for block in result['data']:
            image_id = str(block['id'])
            if image_id not in excluded and block.get('type') == 'Image' and (block.get('image') or {}).get('src') and base.source_info(block)['eligible']:
                candidates[image_id] = block
        print(f'Sampled page {page}; {len(candidates)} unseen eligible candidates.', flush=True)
    contexts, metadata_errors = enrich(client, list(candidates.values()))
    focus = round_state.get('focus', args.focus)
    if focus == 'art-landscape':
        ranked, rankings = focused_candidates(list(candidates.values()), contexts)
    else:
        ranked, rankings = balanced_candidates(list(candidates.values()), contexts, len(candidates))
    random_pool = list(candidates.values())
    random.Random(round_state.get('randomSeed', 0)).shuffle(random_pool)
    random_target = round_state.get('randomTarget', 0)
    failures = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for method, target, source_pool in [('random', random_target, random_pool), ('focused', 200 - random_target, ranked)]:
            saved = sum(image.get('selectionMethod', 'focused') == method for image in images.values() if image.get('batchId') == round_id)
            iterator = iter(source_pool)
            while saved < target:
                blocks = []
                for block in iterator:
                    if str(block['id']) not in added:
                        blocks.append(block)
                    if len(blocks) >= min(20, target - saved):
                        break
                if not blocks:
                    break
                futures = [(block, pool.submit(base.collect_image, client, block)) for block in blocks]
                for block, future in futures:
                    try:
                        record = future.result()
                        image_id = record['id']
                        scores, matches = rankings[image_id]
                        record.update({'batchId': round_id, 'sourceContext': contexts.get(image_id, {}),
                                       'topicScores': scores, 'topicMatches': matches, 'selectionMethod': method})
                        images[image_id] = record
                        added.add(image_id)
                        saved += 1
                        catalog.update({'images': list(images.values()), 'currentBatch': round_id, 'batchFocus': focus})
                        base.atomic_json(ROOT / 'data/catalog.json', catalog)
                    except Exception as error:
                        failures.append({'id': str(block['id']), 'error': str(error)})
                print(f'New images downloaded: {len(added)}/200 ({method}: {saved}/{target}).', flush=True)
    new_images = spread_random([image for image in images.values() if image.get('batchId') == round_id])
    report = {'round': round_id, 'target': 200, 'saved': len(new_images), 'keptFromEarlierRounds': len(base_ids),
              'shortfall': max(0, 200 - len(new_images)), 'unresolvedSources': sum(image['unresolvedSource'] for image in new_images),
              'preferredTopicMatches': sum(bool(image['topicScores']) for image in new_images),
              'articleMetadataRetrieved': sum(image['sourceContext'].get('metadataRetrieved', False) for image in new_images),
              'focus': focus, 'randomImages': sum(image.get('selectionMethod') == 'random' for image in new_images),
              'focusedImages': sum(image.get('selectionMethod', 'focused') == 'focused' for image in new_images),
              'topicCounts': {topic: sum(topic in image['topicScores'] for image in new_images) for topic in [*TOPICS, *FOCUS_PATTERNS]},
              'failures': failures, 'metadataErrors': metadata_errors,
              'completedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}
    catalog.update({'images': [image for image in images.values() if image.get('batchId') != round_id] + new_images, 'currentBatch': round_id, 'importReport': report})
    base.atomic_json(ROOT / 'data/catalog.json', catalog)
    base.atomic_json(ROOT / 'data/import-report.json', report)
    round_state.update({'complete': len(new_images) >= 200, 'addedIds': sorted(added), 'report': report})
    base.atomic_json(state_file, state)
    print(json.dumps(report, indent=2), flush=True)


if __name__ == '__main__':
    main()
