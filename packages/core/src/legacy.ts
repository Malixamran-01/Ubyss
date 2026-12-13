/**
 * Names kept from the platform's first name, Conclave, so installs made before the rename to Ubyss
 * keep working. Nothing here is shown to people.
 */

/**
 * The salt every derived key is made with: webhook and channel addresses, bridge and remote-module
 * signatures, and the cause header. Changing it would break every address and pairing made so far.
 */
export const KEY_SALT = "conclave";

/** Module ids saved before the rename start with this; they are read as the same module under ubyss/. */
export const LEGACY_MODULE_PREFIX = "conclave/";

/** Read a module id saved under the old name as its current one. */
export const currentModuleId = (id: string): string => (id.startsWith(LEGACY_MODULE_PREFIX) ? `ubyss/${id.slice(LEGACY_MODULE_PREFIX.length)}` : id);

/** The cause header outside apps may still send back under the old name. */
export const LEGACY_CAUSE_HEADER = "x-conclave-cause";
