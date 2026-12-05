/**
 * What a photo must show for each evidence rule, and how the AI's verdict is
 * turned into a flag. Photos of items that do not look like a whole car (VIN
 * plate, odometer, scan report, part label) are judged against what was asked,
 * never against "is this a car".
 */
export const RELEVANCE_CATEGORIES = ['matches', 'wrong_view', 'not_vehicle_related', 'unreadable', 'cannot_tell'] as const;
export type RelevanceCategory = (typeof RELEVANCE_CATEGORIES)[number];

export interface Relevance {
  category: RelevanceCategory;
  matches: boolean;
  /** True only when the photo clearly is not what was asked for or is unrelated to the vehicle. */
  flagged: boolean;
  reason: string;
}

const EXPECTATIONS: Record<string, string> = {
  front_vehicle_photo: 'the whole front of the vehicle, ideally including the number plate',
  rear_vehicle_photo: 'the whole rear of the vehicle, ideally including the number plate',
  passenger_side_photo: 'a side view of the vehicle (either side is acceptable: do not judge left versus right)',
  driver_side_photo: 'a side view of the vehicle (either side is acceptable: do not judge left versus right)',
  engine_bay_photo: 'an open engine bay or the front electronics compartment',
  vin_photo: 'a VIN plate or stamped VIN with its characters',
  odometer_photo: 'the dashboard odometer reading and instrument cluster',
  odometer_out_photo: 'the dashboard odometer reading and instrument cluster',
  modifications_photo: 'a modification fitted to the vehicle, or the vehicle area where it is fitted (any normal photo of the vehicle or the fitted item is acceptable, because a modification can be anywhere)',
  back_seat_photo: 'the back seat interior',
  front_seat_photo: 'the front seats and cabin',
  fault_closeup: 'the fault, damage or failed part, or the vehicle area or part it is on (a close or a wider view are both acceptable)',
  fault_location: 'the vehicle area where the fault is located (any normal photo of that area or part is acceptable)',
  failure_images: 'the failure, damage or failed part, or the area it is on (close or wide views are both acceptable)',
  after_repair_photo: 'the repaired area or fitted replacement part',
  old_part_serial: 'a part label, serial number or barcode on the removed part',
  new_part_serial: 'a part label, serial number or barcode on the new part',
  part_barcode: 'a part label, serial number or barcode',
  causal_part_number: 'a part label or part number',
  diagnostic_evidence: 'a diagnostic scan tool screen or printed diagnostic report',
  tier2_hv_pack_label: 'the high-voltage battery pack label',
  tier2_hv_isolation: 'an insulation or isolation test reading or tool',
};

export function describeExpectation(ruleKey: string): string {
  return EXPECTATIONS[ruleKey]
    || `the evidence named by the rule key "${ruleKey}", as a vehicle repair photo (the vehicle, a part, a label, a dashboard or a diagnostic screen)`;
}

export const RELEVANCE_INSTRUCTIONS =
  'Also judge relevance in the relevance field. Category "matches": the photo shows what was requested. '
  + '"wrong_view": it is clearly a different part or view of the vehicle than requested, for example the rear instead of the front; never use it for a different distance, angle or left versus right. '
  + '"not_vehicle_related": it clearly shows something unrelated to vehicles, parts, dealership service or a workshop, such as a person, pet, food, a floor, a wall, a room, a screenshot of a chat or a social post, a meme, or an image that is completely black, white or blank with nothing visible in it. '
  + '"unreadable": some real content is visible but it is too dark, blurred or cropped to judge (never use this for an image that is entirely black or blank). "cannot_tell": you are unsure. '
  + 'Be lenient: use not_vehicle_related only when it is clearly unrelated, and use cannot_tell when in doubt. Give a one-sentence reason a technician can act on.';

export function toRelevance(category: unknown, reason: unknown): Relevance {
  const known = RELEVANCE_CATEGORIES.includes(category as RelevanceCategory) ? (category as RelevanceCategory) : 'cannot_tell';
  return {
    category: known,
    matches: known === 'matches',
    flagged: known === 'wrong_view' || known === 'not_vehicle_related',
    reason: typeof reason === 'string' ? reason.slice(0, 300) : '',
  };
}

/**
 * A photo that is almost entirely one flat tone (all black from a covered camera, all white, blank)
 * is junk whatever it was meant to show. Thresholds are deliberately strict so a dim but real
 * workshop photo (engine bay, underbody) is never treated as blank.
 */
export const BLANK_DARK_MEAN = 10;
export const BLANK_LIGHT_MEAN = 247;
export const BLANK_MAX_SPREAD = 10;

export function isBlankImage(stats: { mean: number; spread: number }): boolean {
  return stats.spread <= BLANK_MAX_SPREAD && (stats.mean <= BLANK_DARK_MEAN || stats.mean >= BLANK_LIGHT_MEAN);
}

export function blankRelevance(mean: number): Relevance {
  return {
    category: 'not_vehicle_related', matches: false, flagged: true,
    reason: mean >= BLANK_LIGHT_MEAN ? 'The photo is completely white or blank.' : 'The photo is completely black. The camera may have been covered.',
  };
}
