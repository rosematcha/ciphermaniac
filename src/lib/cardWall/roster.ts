/**
 * The card wall's cast: Pokemon that currently lead an archetype or do heavy
 * lifting inside one.
 *
 * Curated, not derived. A usage query would churn the wall every day and drag
 * in whatever spiked overnight; this list is a deliberate portrait of the
 * format, so it is edited by hand when the meta actually moves. The printings
 * were resolved against the Online - Last 14 Days report on 2026-12-03 by
 * taking each name's most-played printing, which is the art players recognize.
 *
 * Numbers are the CDN's zero-padded form, so they can go straight into a
 * /thumbnails path (see cardWall/images).
 * @module src/lib/cardWall/roster
 */

/** One card in the wall. */
export interface WallCard {
  name: string;
  set: string;
  number: string;
}

export const WALL_ROSTER: readonly WallCard[] = [
  { name: 'Dragapult ex', set: 'TWM', number: '130' },
  { name: 'Mega Rayquaza ex', set: 'DLR', number: '084' },
  { name: "N's Zoroark ex", set: 'JTG', number: '098' },
  { name: 'Wellspring Mask Ogerpon ex', set: 'TWM', number: '064' },
  { name: 'Chien-Pao', set: 'SSP', number: '056' },
  { name: 'Hydrapple ex', set: 'SCR', number: '014' },
  { name: 'Meganium', set: 'MEG', number: '010' },
  { name: 'Teal Mask Ogerpon ex', set: 'TWM', number: '025' },
  { name: 'Slowking', set: 'SCR', number: '058' },
  { name: 'Alakazam', set: 'MEG', number: '056' },
  { name: 'Dudunsparce', set: 'TEF', number: '129' },
  { name: 'Talonflame ex', set: 'DLR', number: '088' },
  { name: 'Dusknoir', set: 'SFA', number: '020' },
  { name: 'Mega Excadrill ex', set: 'PBL', number: '065' },
  { name: 'Mega Lucario ex', set: 'MEG', number: '077' },
  { name: 'Crustle', set: 'DRI', number: '012' },
  { name: 'Dhelmise', set: 'PBL', number: '039' },
  { name: "Team Rocket's Honchkrow", set: 'ASC', number: '127' },
  { name: 'Dipplin', set: 'TWM', number: '018' },
  { name: 'Seaking', set: 'PRE', number: '021' },
  { name: 'Mega Lopunny ex', set: 'PFL', number: '084' },
  { name: 'Blaziken ex', set: 'JTG', number: '024' },
  { name: "Cynthia's Garchomp ex", set: 'DRI', number: '104' },
  { name: 'Greninja ex', set: 'TWM', number: '106' },
  { name: 'Mega Sharpedo ex', set: 'PFL', number: '061' },
  { name: "Ethan's Typhlosion", set: 'DRI', number: '034' },
  { name: "Ethan's Ho-Oh ex", set: 'DRI', number: '039' },
  { name: 'Mega Golisopod ex', set: 'DLR', number: '011' },
  { name: 'Toucannon', set: 'PBL', number: '068' },
  { name: 'Beedrill ex', set: 'CRI', number: '003' },
  { name: 'Mega Venusaur ex', set: 'MEG', number: '003' },
  { name: 'Igglybuff', set: '30C', number: '120' },
  { name: "Team Rocket's Mewtwo ex", set: 'DRI', number: '081' },
  { name: 'Mega Greninja ex', set: 'CRI', number: '022' },
  { name: "Marnie's Grimmsnarl ex", set: 'DRI', number: '136' },
  { name: 'Mega Froslass ex', set: 'ASC', number: '047' },
  { name: 'Mega Starmie ex', set: 'POR', number: '021' },
  { name: 'Mega Charizard Y ex', set: 'ASC', number: '022' },
  { name: 'Fezandipiti ex', set: 'SFA', number: '038' },
  { name: 'Meowth ex', set: 'POR', number: '062' },
  { name: 'Latias ex', set: 'SSP', number: '076' },
  { name: 'Mega Kangaskhan ex', set: 'MEG', number: '104' },
  { name: 'Munkidori', set: 'TWM', number: '095' },
  { name: 'Budew', set: 'PRE', number: '004' },
  { name: "Lillie's Clefairy ex", set: 'JTG', number: '056' },
  { name: "N's Zekrom", set: 'ASC', number: '155' },
  { name: 'Lunatone', set: 'MEG', number: '074' },
  { name: 'Solrock', set: 'MEG', number: '075' }
];
