export type CustomProviderValue = {
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
};
export type CustomProvider = CustomProviderValue & {
  /** Sealed-box entry name, e.g. "cx0123456789abcd". */
  id: string;
  /** Provider id used in chats/model prefs, e.g. "custom:cx0123456789abcd". */
  providerId: string;
  updatedAt: number;
};
export type CustomUrlResult =
  | { ok: true; baseUrl: string; chatUrl: string }
  | { ok: false; error: string };
export type CustomInputResult =
  | { ok: true; value: CustomProviderValue }
  | { ok: false; field: "name" | "baseUrl" | "apiKey" | "model"; error: string };

export declare const CUSTOM_ENTRY_RE: RegExp;
export declare const CUSTOM_PROVIDER_RE: RegExp;
export declare function isCustomEntryName(name: unknown): boolean;
export declare function isCustomProviderId(id: unknown): boolean;
export declare function customProviderId(entryName: string): string;
export declare function entryNameFromProviderId(id: unknown): string | null;
export declare function newCustomEntryName(suffix?: string): string;
export declare function isPrivateHost(hostname: unknown): boolean;
export declare function normalizeCustomUrl(input: unknown): CustomUrlResult;
export declare function customChatUrl(baseUrl: unknown): string | null;
export declare function validateCustomProviderInput(
  input: { name?: unknown; baseUrl?: unknown; apiKey?: unknown; model?: unknown },
  opts?: { keepKey?: string },
): CustomInputResult;
export declare function serializeCustomProvider(value: CustomProviderValue): string;
export declare function parseCustomProvider(
  entryName: string,
  rawValue: unknown,
  updatedAt?: number,
): CustomProvider | null;
export declare function customProvidersFromOpened(
  opened: Record<string, { value: string; updatedAt?: number }> | null | undefined,
): CustomProvider[];
export declare function customHttpError(name: string, status: number, detail?: string, apiKey?: string): string;
export declare function customUnreachableError(name: string): string;
