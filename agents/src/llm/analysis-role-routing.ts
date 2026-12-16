import { z } from 'zod';

export interface RoleEndpoint {
  url: string;
  key: string;
  model: string;
  source?: 'local' | 'cloud' | 'byo';
  provider?: { order: string[]; allow_fallbacks: false; require_parameters: true };
  /** Diagnostic route selection is not a learning-evidence certification. */
  evidenceAuthority?: 'unverified';
}
export interface RoleRequirements {
  role: 'processor' | 'observer' | 'planner' | 'conversation';
  mode: 'shadow' | 'learning';
  language: string;
  promptVersion: string;
  modality: 'text' | 'audio';
}
const shadowRouteSchema = z.object({
  role: z.literal('observer'),
  mode: z.literal('shadow'),
  url: z.literal('https://openrouter.ai/api/v1'),
  model: z.string().min(1).max(200),
  languages: z.array(z.string().regex(/^[a-z]{2,3}$/)).min(1).max(200),
  promptVersion: z.string().min(1).max(100),
  capabilities: z.array(z.enum(['text-json', 'grounded-observations'])).length(2),
  provider: z.string().regex(/^[a-z0-9][a-z0-9/-]*$/).max(100),
}).strict();

/**
 * Optional shadow-only routing. No automatic model promotion from benchmarks.
 * Ineligible or malformed configuration preserves the incumbent, including BYO.
 * Keys and destinations cannot be replaced by this configuration. A provider pin
 * changes the evidence scope, so even an existing model profile cannot authorize it.
 */
export function resolveAnalysisRoleRoute<T extends RoleEndpoint>(
  base: T,
  requirements: RoleRequirements,
  configured = process.env.LINGLANG_SHADOW_OBSERVER_ROUTE,
): T & RoleEndpoint {
  if (!configured || requirements.role !== 'observer' || requirements.mode !== 'shadow' ||
      requirements.modality !== 'text' || base.source !== 'cloud' ||
      base.url !== 'https://openrouter.ai/api/v1') return base;
  try {
    const route = shadowRouteSchema.parse(JSON.parse(configured));
    if (route.promptVersion !== requirements.promptVersion ||
        !route.languages.includes(requirements.language) ||
        !route.capabilities.includes('text-json') ||
        !route.capabilities.includes('grounded-observations')) return base;
    return {
      ...base,
      model: route.model,
      provider: { order: [route.provider], allow_fallbacks: false, require_parameters: true },
      evidenceAuthority: 'unverified',
    };
  } catch {
    return base;
  }
}
