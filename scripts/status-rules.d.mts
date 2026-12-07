export type Phase = '未开始' | '进行中' | '已结束'
export const PHASES: readonly ['未开始', '进行中', '已结束']
export const TYPE_LIBRARY_VERSION: string
export const TYPE_LIBRARY: Record<string, Record<string, Phase>>
export function toPhase(type: string, value: string): Phase | null
export function parseStatusMap(cell: string): Record<string, string>
export function formatStatusMap(map: Record<string, string>): string
export function normalizeStatusMap(type: string, cell: string, location?: string): { map: Record<string, string>; problems: string[]; legacy: boolean; normalized: string }
export function statusMapLocation(text: string, type: string, profile?: string): string
export type Category = '人' | '事' | '物' | '场'
export const CATEGORIES: readonly Category[]
export const TYPE_CATEGORY: Record<string, Category>
export function categoryOf(type: string, declared?: string, guess?: boolean): Category | null
export const CATEGORY_FIELDS: Record<Category, { required: string[]; known: string[] }>
export const TYPE_OWN_FIELDS: Record<string, { required?: string[]; known: string[] }>
export function fieldsFor(type: string, declared?: string): { required: string[]; known: string[] }
export function looksLikeContactNumber(value: unknown): boolean
