"""Render spatial evidence from study-placement.js using actual replay coordinates."""
import json
from pathlib import Path
import sys
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle, Circle

source = Path(sys.argv[1])
report = json.loads(source.read_text())
destination = Path(sys.argv[2])
tiles = {tile['id']: tile for tile in report['map']['tiles']}
definitions = {d['id']: d for d in report['definitions']}
abbr = {'sunbud': 'Sun', 'twinsun': 'Twin', 'wallnut': 'Wall', 'tallnut': 'Tall',
        'torch': 'Torch', 'puff': 'Puff', 'repeater': 'Repeat', 'witch': 'Witch',
        'cattail': 'Bamboo', 'goopea': 'Goo', 'bramble': 'Root', 'chard': 'Chard',
        'goldmag': 'Magnet', 'cactus': 'Launcher', 'potato': 'Potato'}
palette = {'economy': '#d8ab3c', 'wall': '#718258', 'attack': '#b5544c',
           'trap': '#b5544c', 'leech': '#477f98', 'buff': '#d5792a',
           'decoy': '#9b7db6', 'sniper': '#8c4646'}
panels = [
    (173, (-3, 2, 14, 19), 'A   Border economy | turn 173', set()),
    (149, (10, 18, -1, 5), 'B   Pushback into control | turn 149', {'t34', 't45', 't48'}),
    (237, (17, 26, 13, 19), 'C   Reserved plots become formations | turn 237', {'t91', 't92', 't107'}),
    (221, (3, 10, 14, 19), 'D   Anti-Warp fallback | turn 221', {'t123', 't125'}),
]
fig, axes = plt.subplots(2, 2, figsize=(17, 12), layout='constrained')
fig.suptitle('NguyenLong | observed plant placement\nCoordinates and facing reconstructed from the game replay',
             fontsize=19, fontweight='bold', color='#26382d')
for ax, (turn, (xmin, xmax, ymin, ymax), title, named) in zip(axes.flat, panels):
    snapshot = next(s for s in report['snapshots'] if s['turn'] == turn)
    ax.set_facecolor('#faf9f3')
    ax.set_title(title, loc='left', fontsize=14, fontweight='bold', pad=14)
    inside = lambda x, y: xmin <= x <= xmax and ymin <= y <= ymax
    for tile in tiles.values():
        if not inside(tile['x'], tile['y']):
            continue
        for target_id in tile['out']:
            target = tiles[target_id]
            if inside(target['x'], target['y']):
                ax.annotate('', (target['x'], target['y']), (tile['x'], tile['y']),
                            arrowprops=dict(arrowstyle='->', color='#aaa99d', lw=1.3), zorder=1)
        color = '#cabda0' if tile['kind'] == 'checkpoint' else '#e5e2d5'
        ax.add_patch(Circle((tile['x'], tile['y']), .23, color=color, zorder=2))
        if tile['id'] in named:
            ax.text(tile['x'], tile['y'] - .23, tile['id'], ha='center', va='bottom',
                    fontsize=9, color='#343a35', zorder=5)
    for fort in snapshot['plants']:
        x, y = fort['x'], fort['y']
        if not inside(x, y):
            continue
        own = fort['owner'] == report['humanId']
        category = definitions.get(fort['type'], {}).get('category', 'attack')
        color = palette.get(category, '#888888') if own else '#c6c6c6'
        ax.add_patch(Rectangle((x - .43, y - .43), .86, .86,
                              facecolor=color, edgecolor='#fffdf5', lw=1.6, zorder=3))
        prefix = '' if own else ['You', 'H', 'M', 'E'][fort['owner']] + ' '
        name = abbr.get(fort['type'], fort['type'])
        facing = {'N': '↑', 'E': '→', 'S': '↓', 'W': '←'}.get(fort['facing'], '')
        if (own and definitions.get(fort['type'], {}).get('directional')) or fort['type'] in ['pea', 'snow', 'chomper']:
            name += facing
        ax.text(x, y - .10, prefix + name, ha='center', va='center', fontsize=8.5,
                color='white' if own else '#444444', fontweight='bold', zorder=4)
        ax.text(x, y + .18, fort['plotId'], ha='center', va='center', fontsize=8,
                color='white' if own else '#444444', zorder=4)
    if title.startswith('D'):
        for x, y in [(7, 16), (7, 17), (7, 18)]:
            ax.annotate('', (7, 15), (x, y - .40),
                        arrowprops=dict(arrowstyle='->', color='#a83229', lw=1.6, alpha=.7), zorder=5)
        ax.text(9.6, 14.45, '80 + 80 + 80\nbase damage at t123', ha='right', va='top',
                color='#a83229', fontsize=11, fontweight='bold')
    ax.set_xlim(xmin - .55, xmax + .55)
    ax.set_ylim(ymax + .55, ymin - .55)
    ax.set_aspect('equal')
    ax.set_xticks(range(xmin, xmax + 1))
    ax.set_yticks(range(ymin, ymax + 1))
    ax.tick_params(labelsize=8, length=0, colors='#72776f')
    ax.grid(color='#dfdfd5', linestyle=':', linewidth=.6, zorder=0)
    ax.set_xlabel('x', color='#72776f')
    ax.set_ylabel('y', rotation=0, color='#72776f')
    for spine in ax.spines.values():
        spine.set_visible(False)
fig.supxlabel('Gold = economy   Green = protection   Red = attack / control   Blue = Sun Magnet\n'
              'Orange = Torchwood   Grey = opponent plants (H / M / E). Panel D shows potential fire, not a recorded hit.',
              fontsize=11, color='#4a514a')
fig.savefig(destination, dpi=170, facecolor='#fffef9')
print(destination)
