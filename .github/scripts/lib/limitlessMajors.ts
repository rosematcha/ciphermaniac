/**
 * Decks from limitlesstcg.com's tournament pages, for a closed Standard era
 * whose Regionals join its online events (EFG). An event's `/decklists` page
 * holds every list it posted, so each event is one request.
 *
 * Field policy: the page names the event's full field, and the lists are its
 * top finishers, so success tags are computed against the real field.
 */
import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import { computeSuccessTags } from '../../../shared/data/contracts';
import type { CardTypesDatabase } from '../../../shared/data/cardTypesDatabase.js';
import { hashDeck } from '../../../shared/onlineMeta/tournamentFetcher';
import type { GatheredDeck, OnlineTournamentSummary } from '../../../shared/onlineMeta/types';
import type { DeckPopulation } from './onlineMeta';
import { toCardEntries } from './cityLeagues/decks';
import { parseDecklistPage } from './cityLeagues/parse';
import { emptyPrintMap, LIMITLESS_ORIGIN } from './cityLeagues/prints';
import type { CityLeagueList } from './cityLeagues/types';

const DECK_SOURCE = 'limitless-majors';
const FORMAT = 'STANDARD';
const HEADING = /^(\d+)\D*?\s+(\S.*)$/;
const DATE = /(\d{1,2})[a-z]*\s+([A-Za-z]+)\s+(\d{4})/;
const PLAYERS = /([\d,]+)\s+Players/;
const DECK_SIZE = 60;
/** These pages draw the Prism Star symbol, which Limitless Play spells out in card names. */
const PRISM_STAR = /\s*♢$/;
/** What the page titles a list it has no archetype for. */
const UNTITLED = 'Decklist';

/** One posted list, as the decklists page heads it. */
export interface MajorList {
  placement: number;
  player: string;
  archetype: string;
  list: CityLeagueList;
}

export interface MajorEvent {
  id: string;
  name: string;
  /** `YYYY-MM-DD`. */
  date: string;
  players: number;
  lists: MajorList[];
}

/** Our tournament id for a limitlesstcg.com event, which is never a Play id. */
export function majorTournamentId(id: number): string {
  return `limitless-${id}`;
}

function eventDate(line: string): string {
  const match = DATE.exec(line);
  const ms = match ? Date.parse(`${match[1]} ${match[2]} ${match[3]} UTC`) : Number.NaN;
  if (!Number.isFinite(ms)) {
    throw new Error(`No event date in "${line.trim()}"`);
  }
  return new Date(ms).toISOString().slice(0, 10);
}

function fieldSize(line: string): number {
  const players = Number(PLAYERS.exec(line)?.[1]?.replace(/,/g, ''));
  if (!Number.isInteger(players) || players < 1) {
    throw new Error(`No field size in "${line.trim()}"`);
  }
  return players;
}

/** One posted list, or null when it lists some cards but not 60. */
function parseBlock(block: ReturnType<CheerioAPI>, html: string, listId: string): MajorList | null {
  const toggle = block.find('.decklist-toggle').first().text().trim();
  const heading = HEADING.exec(toggle);
  const list = parseDecklistPage(html, listId);
  const cards = list.cards.reduce((total, card) => total + card.count, 0);
  if (!heading || !cards) {
    throw new Error(`Unreadable list "${toggle}" (${cards} cards)`);
  }
  if (cards !== DECK_SIZE) {
    console.warn(`[limitless-majors] Skipped "${toggle}" (${cards} cards)`);
    return null;
  }
  const title = block.find('.decklist').attr('data-title')?.trim();
  return {
    placement: Number(heading[1]),
    player: heading[2].trim(),
    archetype: title && title !== UNTITLED ? title : 'Other',
    list: { ...list, cards: list.cards.map(card => ({ ...card, name: card.name.replace(PRISM_STAR, ' Prism Star') })) }
  };
}

/**
 * An event's decklists page. Every posted list must read as a placed list of
 * cards, or the page is refused whole. One posted short of 60 cards is skipped.
 * @param html - `/tournaments/{id}/decklists`
 * @param id - The limitlesstcg.com tournament id
 * @returns The event and its lists in finishing order
 */
export function parseMajorDecklists(html: string, id: number): MajorEvent {
  const $ = cheerio.load(html);
  const line = $('.infobox-line').first().text();
  const blocks = $('.tournament-decklist');
  const lists = blocks.map((index, element) => parseBlock($(element), $.html(element), `${id}-${index}`)).get();
  // One short list is the event's typo; more would mean the page now reads wrong.
  if (blocks.length - lists.length > 1) {
    throw new Error(`limitlesstcg.com tournament ${id} has ${blocks.length - lists.length} lists without 60 cards`);
  }
  return {
    id: majorTournamentId(id),
    name: $('.infobox-heading').first().text().trim(),
    date: eventDate(line),
    players: fieldSize(line),
    lists
  };
}

function toSummary(event: MajorEvent): OnlineTournamentSummary {
  return {
    id: event.id,
    name: event.name,
    date: `${event.date}T00:00:00.000Z`,
    format: FORMAT,
    platform: null,
    game: 'PTCG',
    players: event.players,
    organizer: null,
    organizerId: null
  };
}

async function toDeck(
  event: MajorEvent,
  entry: MajorList,
  cardTypesDb: CardTypesDatabase | null
): Promise<GatheredDeck> {
  const cards = toCardEntries(entry.list, emptyPrintMap(), cardTypesDb);
  const summary = toSummary(event);
  return {
    id: await hashDeck(cards, `${event.id}::${entry.player}::${entry.placement}`),
    player: entry.player,
    playerId: null,
    country: null,
    placement: entry.placement,
    archetype: entry.archetype,
    archetypeId: null,
    archetypeSource: 'limitless-title',
    cards,
    hasDecklist: cards.length > 0,
    tournamentId: summary.id,
    tournamentName: summary.name,
    tournamentDate: summary.date,
    tournamentPlayers: event.players,
    tournamentFormat: FORMAT,
    tournamentPlatform: null,
    tournamentOrganizer: null,
    deckSource: DECK_SOURCE,
    successTags: computeSuccessTags(entry.placement, event.players)
  };
}

/**
 * Every posted list of the given events. A page that can't be read, or that
 * posts no lists, fails the run rather than publishing the era without it.
 * @param ids - limitlesstcg.com tournament ids
 * @param fetchText - Reads a page; the polite fetcher in production
 * @param cardTypesDb - Card types for the decks' cards, when loaded
 */
export async function gatherMajors(
  ids: readonly number[],
  fetchText: (url: string) => Promise<string>,
  cardTypesDb: CardTypesDatabase | null
): Promise<DeckPopulation> {
  const population: DeckPopulation = { tournaments: [], decks: [] };
  for (const id of ids) {
    const event = parseMajorDecklists(await fetchText(`${LIMITLESS_ORIGIN}/tournaments/${id}/decklists`), id);
    if (!event.lists.length) {
      throw new Error(`limitlesstcg.com tournament ${id} posted no decklists`);
    }
    population.tournaments.push(toSummary(event));
    population.decks.push(...(await Promise.all(event.lists.map(entry => toDeck(event, entry, cardTypesDb)))));
  }
  return population;
}
