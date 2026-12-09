/**
 * Owner details for the return label that goes on the bottom of each deck box.
 * It's one person's details for every box, so it lives in its own storage key
 * rather than in each queued label: change a phone number once and every return
 * label follows, and an exported queue never carries it.
 */
import { isRecord } from '../../../shared/data/validate';

export const CONTACT_STORAGE_KEY = 'cm:labelmaker:contact:v1';

export interface Contact {
  name: string;
  phone: string;
  email: string;
  discord: string;
}

export const emptyContact: Contact = { name: '', phone: '', email: '', discord: '' };

export function hasContact(c: Contact): boolean {
  return Object.values(c).some(v => v.trim().length > 0);
}

/** The lines under the name on a return label, blanks dropped. */
export function contactDetails(c: Contact): string[] {
  const discord = c.discord.trim();
  return [c.phone.trim(), c.email.trim(), discord ? `Discord: ${discord}` : ''].filter(Boolean);
}

export function loadContact(storage: Storage): Contact {
  try {
    const raw: unknown = JSON.parse(storage.getItem(CONTACT_STORAGE_KEY) ?? 'null');
    if (!isRecord(raw)) {
      return { ...emptyContact };
    }
    const pick = (key: keyof Contact) => (typeof raw[key] === 'string' ? raw[key] : '');
    return { name: pick('name'), phone: pick('phone'), email: pick('email'), discord: pick('discord') };
  } catch {
    return { ...emptyContact };
  }
}

export function saveContact(storage: Storage, c: Contact): void {
  try {
    storage.setItem(CONTACT_STORAGE_KEY, JSON.stringify(c));
  } catch {
    /* storage unavailable — the footer still prints this session */
  }
}
