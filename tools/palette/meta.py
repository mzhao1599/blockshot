"""Hand-kept facts the jar cannot tell us: exclusions, rarity, first Java version, Bedrock ids.

Every entry is recall, not read from a file; uncertain ones are marked. The build script fails
if a measured block is missing from SINCE, so a new game version forces a human look.
"""

# Blocks that pass the full-opaque-cube test but should not be in a build, with the reason.
DENY = {
    **{b: 'falls (gravity)' for b in ['sand', 'red_sand', 'gravel'] + [
        c + '_concrete_powder' for c in ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
                                         'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']]},
    'bedrock': 'unobtainable in survival', 'reinforced_deepslate': 'unobtainable in survival',
    'budding_amethyst': 'unobtainable in survival', 'test_instance_block': 'technical block',
    'jukebox': 'block entity', 'blast_furnace': 'block entity',
    'tnt': 'explodes', 'redstone_lamp': 'lights up next to power (redstone_block)',
    'redstone_ore': 'lights up when touched', 'deepslate_redstone_ore': 'lights up when touched',
    'mycelium': 'turns to dirt when covered', 'crimson_nylium': 'turns to netherrack when covered',
    'warped_nylium': 'turns to netherrack when covered',
}
LIVE_CORAL = ['tube', 'brain', 'bubble', 'fire', 'horn']
DENY.update({c + '_coral_block': 'dies (changes color) out of water' for c in LIVE_CORAL})
# Unwaxed copper oxidizes and changes color; the waxed ids share the same textures and stay put.
for stage in ['', 'exposed_', 'weathered_', 'oxidized_']:
    for kind in ['copper', 'cut_copper', 'chiseled_copper', 'copper_bulb']:
        b = stage + kind if not (stage == '' and kind == 'copper') else 'copper_block'
        DENY[b] = 'oxidizes (use the waxed id)'
        if kind == 'copper_bulb':
            DENY['waxed_' + b] = 'lights up next to power (redstone_block)'
DENY_PREFIX = {'infested_': 'infested (silverfish)'}

# 'r' = expensive or rare in survival; everything else is 'c'.
RARE = set('''coal_block iron_block gold_block diamond_block emerald_block lapis_block redstone_block netherite_block
ancient_debris raw_iron_block raw_gold_block raw_copper_block crying_obsidian gilded_blackstone lodestone sponge wet_sponge
prismarine prismarine_bricks dark_prismarine sea_lantern amethyst_block honeycomb_block
ochre_froglight verdant_froglight pearlescent_froglight
coal_ore iron_ore gold_ore diamond_ore emerald_ore lapis_ore copper_ore nether_gold_ore nether_quartz_ore
deepslate_coal_ore deepslate_iron_ore deepslate_gold_ore deepslate_diamond_ore deepslate_emerald_ore deepslate_lapis_ore
deepslate_copper_ore'''.split())
RARE |= {b for b in ['dead_' + c + '_coral_block' for c in LIVE_CORAL]}
RARE |= {s + 'copper' for s in ['waxed_', 'waxed_exposed_', 'waxed_weathered_', 'waxed_oxidized_']}
RARE |= {s + k for s in ['waxed_', 'waxed_exposed_', 'waxed_weathered_', 'waxed_oxidized_']
         for k in ['copper_block', 'cut_copper', 'chiseled_copper']}

COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan',
          'purple', 'blue', 'brown', 'green', 'red', 'black']
WOODS_113 = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak']


def wood(w, stem='log', bark='wood'):
    return [w + '_planks', f'{w}_{stem}', f'{w}_{bark}', f'stripped_{w}_{stem}', f'stripped_{w}_{bark}']


# First Java release in which this exact namespaced id is valid. Floor is 1.13 (the flattening):
# schematics and structure files use these ids, so nothing older matters to an exporter.
SINCE = {}
def _since(v, ids):
    for b in ids if isinstance(ids, list) else ids.split():
        SINCE[b] = v

_since('1.13', [c + s for c in COLORS for s in ['_concrete', '_wool', '_terracotta', '_glazed_terracotta']]
       + [b for w in WOODS_113 for b in wood(w)] + [f'dead_{c}_coral_block' for c in LIVE_CORAL])
_since('1.13', '''stone granite polished_granite diorite polished_diorite andesite polished_andesite cobblestone
mossy_cobblestone stone_bricks mossy_stone_bricks cracked_stone_bricks chiseled_stone_bricks bricks sandstone
chiseled_sandstone cut_sandstone smooth_sandstone red_sandstone chiseled_red_sandstone cut_red_sandstone
smooth_red_sandstone obsidian end_stone end_stone_bricks purpur_block purpur_pillar quartz_block chiseled_quartz_block
quartz_pillar smooth_quartz smooth_stone prismarine prismarine_bricks dark_prismarine sea_lantern netherrack
nether_bricks red_nether_bricks nether_wart_block glowstone magma_block bone_block soul_sand snow_block packed_ice
blue_ice clay dirt coarse_dirt podzol terracotta hay_block pumpkin melon bookshelf crafting_table note_block
redstone_block coal_block iron_block gold_block diamond_block emerald_block lapis_block coal_ore iron_ore gold_ore
diamond_ore emerald_ore lapis_ore nether_quartz_ore sponge wet_sponge dried_kelp_block''')
_since('1.14', 'smithing_table')
_since('1.15', 'honeycomb_block')
_since('1.16', wood('crimson', 'stem', 'hyphae') + wood('warped', 'stem', 'hyphae') + '''netherite_block ancient_debris
crying_obsidian blackstone polished_blackstone polished_blackstone_bricks cracked_polished_blackstone_bricks
chiseled_polished_blackstone gilded_blackstone basalt polished_basalt soul_soil warped_wart_block shroomlight
nether_gold_ore chiseled_nether_bricks cracked_nether_bricks quartz_bricks lodestone target'''.split())
_since('1.17', '''amethyst_block calcite tuff dripstone_block raw_iron_block raw_gold_block raw_copper_block deepslate
cobbled_deepslate polished_deepslate deepslate_bricks deepslate_tiles cracked_deepslate_bricks cracked_deepslate_tiles
chiseled_deepslate smooth_basalt moss_block rooted_dirt copper_ore deepslate_copper_ore deepslate_coal_ore
deepslate_iron_ore deepslate_gold_ore deepslate_diamond_ore deepslate_emerald_ore deepslate_lapis_ore
waxed_copper_block waxed_exposed_copper waxed_weathered_copper waxed_oxidized_copper waxed_cut_copper
waxed_exposed_cut_copper waxed_weathered_cut_copper waxed_oxidized_cut_copper''')
_since('1.19', wood('mangrove') + '''mud packed_mud mud_bricks muddy_mangrove_roots sculk ochre_froglight
verdant_froglight pearlescent_froglight'''.split())
_since('1.20', wood('cherry') + 'bamboo_block stripped_bamboo_block bamboo_planks bamboo_mosaic'.split())
_since('1.21', '''polished_tuff tuff_bricks chiseled_tuff chiseled_tuff_bricks waxed_chiseled_copper
waxed_exposed_chiseled_copper waxed_weathered_chiseled_copper waxed_oxidized_chiseled_copper''')
_since('1.21.4', wood('pale_oak') + 'pale_moss_block resin_block resin_bricks chiseled_resin_bricks'.split())
# Added after my knowledge ends; the only fact known is that the 26.3 jar has them. Upper bound.
SINCE_UNSURE = set(wood('poplar') + '''cinnabar chiseled_cinnabar cinnabar_bricks polished_cinnabar sulfur chiseled_sulfur
sulfur_bricks polished_sulfur potent_sulfur'''.split())
for b in SINCE_UNSURE:
    SINCE[b] = '26.3'

# Current Bedrock Edition ids that differ from Java. (id, sure)
BEDROCK = {
    'bricks': ('brick_block', True), 'end_stone_bricks': ('end_bricks', True), 'nether_bricks': ('nether_brick', True),
    'red_nether_bricks': ('red_nether_brick', True), 'magma_block': ('magma', True), 'snow_block': ('snow', True),
    'melon': ('melon_block', True), 'note_block': ('noteblock', True), 'rooted_dirt': ('dirt_with_roots', True),
    'nether_quartz_ore': ('quartz_ore', True), 'waxed_copper_block': ('waxed_copper', True),
    'terracotta': ('hardened_clay', False), 'light_gray_glazed_terracotta': ('silver_glazed_terracotta', False),
}
# Same id as Java, but only true since Bedrock split old data-value blocks (1.20.x-1.21.x); recall is shaky.
BEDROCK_UNSURE_SAME = set([c + '_terracotta' for c in COLORS] + '''coarse_dirt wet_sponge stone_bricks mossy_stone_bricks
cracked_stone_bricks chiseled_stone_bricks sandstone chiseled_sandstone cut_sandstone smooth_sandstone red_sandstone
chiseled_red_sandstone cut_red_sandstone smooth_red_sandstone quartz_block chiseled_quartz_block quartz_pillar
smooth_quartz purpur_block purpur_pillar prismarine prismarine_bricks dark_prismarine'''.split()
    + [f'dead_{c}_coral_block' for c in LIVE_CORAL] + [f'{w}_wood' for w in WOODS_113]
    + [f'stripped_{w}_wood' for w in WOODS_113] + sorted(SINCE_UNSURE))
