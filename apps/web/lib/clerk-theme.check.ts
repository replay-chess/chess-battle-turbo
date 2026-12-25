// Type-only check of lib/clerk-theme.ts against Clerk's own appearance types (Clerk Core 3 upgrade). The theme objects
// are plain literals passed through functions, so TypeScript's excess-property check never sees them: Core 2's
// deprecated variable names (colorText, colorTextSecondary, colorInputBackground, spacingUnit, …), removed in Core 3,
// were silently ignored at runtime. This file fails `tsc` when a `variables` key is not one Clerk knows. Never imported.
import type { ComponentProps } from "react";
import type { ClerkProvider, SignIn } from "@clerk/nextjs";
import { getClerkAppearance, getClerkAuthShellAppearance, getClerkSignInAppearance } from "./clerk-theme";

type ProviderAppearance = NonNullable<ComponentProps<typeof ClerkProvider>["appearance"]>;
type SignInAppearance = NonNullable<ComponentProps<typeof SignIn>["appearance"]>;
type ClerkVariables = NonNullable<SignInAppearance extends { variables?: infer V } ? V : never>;
type UnknownKeys<T> = Exclude<keyof T, keyof ClerkVariables>;
type NoUnknown<T> = [UnknownKeys<T>] extends [never] ? true : UnknownKeys<T>;

export const providerLight: ProviderAppearance = getClerkAppearance("light");
export const providerDark: ProviderAppearance = getClerkAppearance("dark");
export const signIn: SignInAppearance = getClerkSignInAppearance("light");
export const authShell: SignInAppearance = getClerkAuthShellAppearance("dark");
export const appearanceVariables: NoUnknown<ReturnType<typeof getClerkAppearance>["variables"]> = true;
export const signInVariables: NoUnknown<ReturnType<typeof getClerkSignInAppearance>["variables"]> = true;
export const authShellVariables: NoUnknown<ReturnType<typeof getClerkAuthShellAppearance>["variables"]> = true;
