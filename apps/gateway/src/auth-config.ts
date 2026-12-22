/** Anmeldeanbieter aus der Konfiguration lesen und prüfen (OIDC, Zitadel, GitHub, einfaches OAuth 2.0). */

export type AuthProviderType = 'oidc' | 'zitadel' | 'oauth2' | 'github';
export type ClientAuth = 'auto' | 'basic' | 'post' | 'none';

export interface AuthProvider {
  id: string;
  /** Beschriftung auf der Auswahlseite */
  label: string;
  type: AuthProviderType;
  issuer: string;
  clientId: string;
  clientSecret?: string;
  /** Wie sich das Gateway am Token-Endpunkt ausweist; "auto" probiert Post und Basic */
  clientAuth: ClientAuth;
  scopes: string[];
  /** Nur OAuth 2.0 ohne OIDC: Feld mit der unveränderlichen Nutzerkennung */
  idClaim: string;
  groupsClaim: string;
  departmentClaim: string;
  adminGroup?: string;
  /** Zugang nur, wenn mindestens eine der drei Listen passt (alle leer = jeder, den der Anbieter anmeldet) */
  allowedGroups: string[];
  allowedDomains: string[];
  allowedUsers: string[];
  /** Nutzerkennungen erhalten "<id>:" als Präfix, damit sich Anbieter nicht überschneiden */
  prefixed: boolean;
  /** Bei diesem Anbieter kann sich jeder ein Konto anlegen */
  isPublic: boolean;
  /** Zusatzanbieter: Dürfen seine Nutzer firmenweite Inhalte und das Kollegenverzeichnis sehen? */
  companyAccess: boolean;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  userinfoEndpoint?: string;
}

type Raw = Record<string, any>;

export const ZITADEL_ROLES = 'urn:zitadel:iam:org:project:roles';
export const ZITADEL_METADATA = 'urn:zitadel:iam:user:metadata';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter((x): x is string => !!x) : []);

const TYPES: AuthProviderType[] = ['oidc', 'zitadel', 'oauth2', 'github'];
const CLIENT_AUTH: ClientAuth[] = ['auto', 'basic', 'post', 'none'];
const PUBLIC_ISSUERS = /^https:\/\/(accounts\.google\.com|gitlab\.com|appleid\.apple\.com|login\.microsoftonline\.com\/(common|organizations|consumers)(\/|$))/i;

function defaultScopes(type: AuthProviderType, roles: string[]): string[] {
  switch (type) {
    case 'github':
      return ['read:user', 'user:email', 'read:org'];
    case 'oauth2':
      return [];
    case 'zitadel':
      // Die Rollen-Scopes liefern den Rollen-Claim auch ohne „Assert Roles on Authentication“ im Projekt
      return ['openid', 'profile', 'email', ZITADEL_METADATA, ...[...new Set(roles)].map((r) => `urn:zitadel:iam:org:project:role:${r}`)];
    default:
      return ['openid', 'profile', 'email'];
  }
}

function parseProvider(raw: Raw, base: { id: string; label: string; prefixed: boolean }): AuthProvider {
  const { id } = base;
  const fail = (msg: string): never => {
    throw new Error(`Anmeldeanbieter "${id}": ${msg}`);
  };
  const type = (str(raw.type) ?? 'oidc') as AuthProviderType;
  if (!TYPES.includes(type)) fail(`unbekannter "type" "${type}" (möglich: ${TYPES.join(', ')}).`);
  const clientAuth = (str(raw.clientAuth) ?? 'auto') as ClientAuth;
  if (!CLIENT_AUTH.includes(clientAuth)) fail(`unbekanntes "clientAuth" "${clientAuth}" (möglich: ${CLIENT_AUTH.join(', ')}).`);

  const github = type === 'github';
  const zitadel = type === 'zitadel';
  const adminGroup = str(raw.adminGroup);
  const allowedGroups = list(raw.allowedGroups);
  const p: AuthProvider = {
    id,
    label: str(raw.label) ?? (github ? 'GitHub' : base.label),
    type,
    issuer: (str(raw.issuer) ?? '').replace(/\/$/, ''),
    clientId: str(raw.clientId) ?? '',
    clientSecret: str(raw.clientSecret),
    clientAuth,
    scopes: list(raw.scopes).length ? list(raw.scopes) : defaultScopes(type, [...(adminGroup ? [adminGroup] : []), ...allowedGroups]),
    idClaim: str(raw.idClaim) ?? (github ? 'id' : 'sub'),
    groupsClaim: str(raw.groupsClaim) ?? (zitadel ? ZITADEL_ROLES : 'groups'),
    departmentClaim: str(raw.departmentClaim) ?? (zitadel ? `${ZITADEL_METADATA}.department` : 'department'),
    adminGroup,
    allowedGroups,
    allowedDomains: list(raw.allowedDomains).map((d) => d.toLowerCase().replace(/^@/, '')),
    allowedUsers: list(raw.allowedUsers).map((u) => u.toLowerCase()),
    prefixed: base.prefixed,
    isPublic: false,
    companyAccess: !base.prefixed || raw.companyAccess === true,
    authorizationEndpoint: str(raw.authorizationEndpoint) ?? (github ? 'https://github.com/login/oauth/authorize' : undefined),
    tokenEndpoint: str(raw.tokenEndpoint) ?? (github ? 'https://github.com/login/oauth/access_token' : undefined),
    userinfoEndpoint: str(raw.userinfoEndpoint) ?? (github ? 'https://api.github.com/user' : undefined),
  };

  if (!p.clientId) fail('"clientId" fehlt.');
  if (type === 'oauth2' || github) {
    if (!p.authorizationEndpoint || !p.tokenEndpoint || !p.userinfoEndpoint) fail('"authorizationEndpoint", "tokenEndpoint" und "userinfoEndpoint" sind nötig.');
  } else if (!p.issuer) fail('"issuer" fehlt.');

  // Bei reinem OAuth 2.0 ist unbekannt, wer dort Konten anlegen darf: im Zweifel jeder
  p.isPublic = PUBLIC_ISSUERS.test(p.issuer) || p.authorizationEndpoint?.startsWith('https://github.com/') || (type === 'oauth2' ? raw.public !== false : raw.public === true);
  if (p.isPublic && !p.allowedGroups.length && !p.allowedDomains.length && !p.allowedUsers.length) {
    fail('Hier kann sich jeder ein Konto anlegen. Setze "allowedGroups", "allowedDomains" oder "allowedUsers", sonst hätte jeder Zugang.' + (type === 'oauth2' ? ' Gehört der Anbieter der Firma, setze "public": false.' : ''));
  }
  return p;
}

/**
 * Der Anbieter direkt unter "auth" ist der Hauptanbieter; seine Nutzerkennungen bleiben ohne Präfix.
 * Weitere stehen in "auth.providers".
 */
export function resolveProviders(auth: Raw, env: NodeJS.ProcessEnv): AuthProvider[] {
  const main: Raw = {
    ...auth,
    type: env.BH_OIDC_TYPE || auth.type,
    issuer: env.BH_OIDC_ISSUER || auth.issuer,
    clientId: env.BH_OIDC_CLIENT_ID || auth.clientId,
    clientSecret: env.BH_OIDC_CLIENT_SECRET || auth.clientSecret,
  };
  const extra: Raw[] = Array.isArray(auth.providers) ? auth.providers : [];
  const out: AuthProvider[] = [];
  if (str(main.clientId) || (str(main.issuer) && !extra.length)) {
    if (!str(main.issuer) && ['oidc', 'zitadel', undefined].includes(str(main.type))) throw new Error('OIDC ist aktiv, aber "auth.issuer" oder "auth.clientId" fehlt in der Konfiguration.');
    out.push(parseProvider(main, { id: 'haupt', label: 'Firmenkonto', prefixed: false }));
  }
  for (const raw of extra) {
    const id = str(raw?.id) ?? '';
    if (!/^[a-z0-9-]{1,32}$/.test(id) || ['haupt', 'service', 'dev'].includes(id)) {
      throw new Error(`auth.providers: Jeder Anbieter braucht eine "id" aus Kleinbuchstaben, Ziffern und Bindestrichen (nicht "haupt", "service" oder "dev"); erhalten: "${id}".`);
    }
    if (out.some((p) => p.id === id)) throw new Error(`auth.providers: Die id "${id}" kommt doppelt vor.`);
    out.push(parseProvider(raw, { id, label: id, prefixed: true }));
  }
  if (!out.length) throw new Error('OIDC ist aktiv, aber "auth.issuer" oder "auth.clientId" fehlt in der Konfiguration.');
  return out;
}
