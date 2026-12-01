/**
 * An event's short name. Its own module so Draft and the Draft notice share it
 * without either chunk carrying the other's code.
 * @module shared/live/eventName
 */

/** An event's name without its kind: `Stuttgart` for Stuttgart Regional Championships. */
export const shortName = (name: string): string => name.replace(/ (Regional|International|World) Championships$/, '');
