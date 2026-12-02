export const AGENTS: string
export const ROOT_PROFILE: string
export const OLD_PROFILE: string
export const START: string
export const END: string
export function resolveRegistration(root: string, read?: (rel: string) => string): {
  path: string | null
  text: string
  old: boolean
  warnings: string[]
}
export function legacyProfiles(root: string): string[]
export function registrationSection(agents: string): { problem: string } | { start: number; end: number; old: boolean; text: string; guide: string } | null
export function putRegistration(agents: string, text: string, options?: { old?: boolean; guide?: string }): string
