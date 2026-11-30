export type Phase = '未开始' | '进行中' | '已结束'
export const PHASES: readonly ['未开始', '进行中', '已结束']
export const TYPE_LIBRARY_VERSION: string
export const TYPE_LIBRARY: Record<string, Record<string, Phase>>
export function toPhase(type: string, value: string): Phase | null
export function parseStatusMap(cell: string): Record<string, string>
export function formatStatusMap(map: Record<string, string>): string
export function normalizeStatusMap(type: string, cell: string, location?: string): { map: Record<string, string>; problems: string[]; legacy: boolean; normalized: string }
export function statusMapLocation(text: string, type: string, profile?: string): string
