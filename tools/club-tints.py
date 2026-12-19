#!/usr/bin/env python3
"""Regenerates the auto-mapped section of app/club.css from the base styles in app/index.html.

The Classic look hard-codes champagne gold, indigo tints, big corners and soft gradients in many rules.
For the Club look each of those declarations gets a flat equivalent: gold -> the accent, indigo -> neutral,
gradients -> a flat panel, corners -> 4 or 6px. Hand-written rules further down club.css win over these.
Run after changing the base CSS:  python3 tools/club-tints.py
"""
import re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
html = (root / 'app/index.html').read_text()
css = re.sub(r'/\*.*?\*/', '', html[html.index('<style>') + 7:html.index('</style>')], flags=re.S)
GOLD = r'rgba\((?:241,\s*207,\s*134|241,\s*190,\s*90|241,\s*196,\s*104|255,\s*196,\s*0),\s*([\d.]+)\)'
NAVY_LIGHT = r'rgba\((?:150,\s*166,\s*232|160,\s*176,\s*236|170,\s*184,\s*245|180,\s*192,\s*245|214,\s*222,\s*255|122,\s*132,\s*190),\s*([\d.]+)\)'
NAVY_DARK = r'rgba\((?:6,\s*9,\s*22|14,\s*18,\s*38|10,\s*14,\s*28|17,\s*23,\s*46|24,\s*31,\s*60|13,\s*18,\s*38|21,\s*28,\s*61),\s*([\d.]+)\)'
GOLD_HEX = r'#(?:f1cf86|f5d99f|e6a83a(?:cc)?|f9e5b8|e2b45f|f6dc9e|e2b35e|d9a74e|d9a952|f8e2b0|c99a45)\b'
NAVY_HEX = r'#(?:151d3b|10162d|151c3d|0d1226|121937|2b3670|141a38|18204a|1a2040|0a0e1c|121933|b8bdd8|c9cde6|c3c8e0)\b'
SKIP = re.compile(r'data-bg|data-banner|\.bn-|data-board|#bgfx|\.sq\.(l|d|chk|good|bad|um\d|pre)\b|@font-face')
pct = lambda a: f'{round(float(a) * 100)}%'

def fix(sel, prop, val):
    v = val
    if prop in ('border-radius',):
        m = re.fullmatch(r'(\d+)px', v.strip())
        if not m or int(m.group(1)) < 8: return None
        return '6px' if 20 <= int(m.group(1)) < 900 else '4px'
    if not re.search(GOLD + '|' + NAVY_LIGHT + '|' + NAVY_DARK + '|' + GOLD_HEX + '|' + NAVY_HEX, v, flags=re.I): return None
    if prop in ('background', 'background-image') and 'gradient(' in v:
        if re.search(GOLD_HEX, v, flags=re.I) and not re.search(NAVY_HEX + '|' + NAVY_LIGHT, v, flags=re.I): return 'var(--acc)'
        return 'var(--panel)'
    if prop == 'filter' and re.search(GOLD, v): return 'none'   # gold glows: gone
    if prop == 'box-shadow':
        def glow(part):
            if 'inset' in part or not re.search(GOLD, part): return False
            L = re.findall(r'(?<![\w.(,])-?[\d.]+(?:px)?(?![\w.%)])', re.sub(r'rgba?\([^)]*\)', '', part))
            return len(L) >= 3 and L[2] not in ('0', '0px')
        parts = [p for p in re.split(r',(?![^()]*\))', v) if not glow(p)]
        v = ','.join(parts) if parts else 'none'
    v = re.sub(GOLD, lambda m: f'color-mix(in srgb,var(--acc) {pct(m.group(1))},transparent)', v)
    v = re.sub(NAVY_LIGHT, lambda m: f'rgba(255,255,255,{m.group(1)})', v)
    v = re.sub(NAVY_DARK, lambda m: f'rgba(0,0,0,{m.group(1)})', v)
    v = re.sub(GOLD_HEX, 'var(--acc)', v, flags=re.I)
    v = re.sub(NAVY_HEX, lambda m: 'var(--mute)' if m.group(0).lower() in ('#b8bdd8', '#c9cde6', '#c3c8e0') else 'var(--panel)', v, flags=re.I)
    return v

def rules(block):
    out = []
    for sel, body in re.findall(r'([^{}]+)\{([^{}]*)\}', block):
        sel = ' '.join(sel.split())
        if SKIP.search(sel) or sel.startswith(('from', 'to')) or re.match(r'^[\d.,% ]+$', sel) or sel.startswith(':root'): continue
        decls = []
        for d in re.split(r';(?![^()]*\))', body):
            if ':' not in d: continue
            p, v = d.split(':', 1); p = p.strip(); nv = fix(sel, p, v.strip())
            if nv is not None and nv != v.strip(): decls.append(f'{"background-color" if p == "background" and re.fullmatch(r"rgba?\([^)]*\)", nv) else p}:{nv}')
        if decls:
            pre = ','.join('[data-look=club] ' + s.strip() if not s.strip().startswith(('html', 'body')) else re.sub(r'^(html|body)', r'[data-look=club] \1' if s.strip().startswith('body') else r'html[data-look=club]', s.strip()) for s in re.split(r',(?![^()]*\))', sel))
            out.append(f'{pre}{{{";".join(decls)}}}')
    return out

# split top-level @media / @supports blocks from plain rules; skip @keyframes
out, i, plain = [], 0, ''
for m in re.finditer(r'@(media|supports|keyframes)[^{]*\{', css):
    if m.start() < i: continue
    plain_part = css[i:m.start()]; depth, j = 1, m.end()
    while depth and j < len(css): depth += {'{': 1, '}': -1}.get(css[j], 0); j += 1
    out += rules(plain_part)
    if m.group(1) != 'keyframes':
        inner = rules(css[m.end():j - 1])
        if inner: out.append(css[m.start():m.end()].strip() + '\n' + '\n'.join(inner) + '\n}')
    i = j
out += rules(css[i:])
p = root / 'app/club.css'; s = p.read_text(); A, B = '/* >>> auto-mapped from the base styles by tools/club-tints.py — do not edit by hand */', '/* <<< end auto-mapped */'
gen = A + '\n' + '\n'.join(out) + '\n' + B
s = s[:s.index(A)] + gen + s[s.index(B) + len(B):] if A in s else s.replace('\n/* ---- type:', '\n' + gen + '\n\n/* ---- type:', 1)
p.write_text(s); print(len(out), 'rules,', len(gen), 'bytes')
