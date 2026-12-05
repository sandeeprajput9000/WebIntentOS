import { ActionLog } from './models.js';
import type { AuthUser } from './auth.js';

export async function audit(user: AuthUser, fields: { command?: string; workflowId?: string; actionName: string; targetType?: string; targetId?: string; previousState?: unknown; newState?: unknown; status: 'success'|'failure'|'blocked'; errorDetails?: string; approvalInformation?: unknown }) {
  await ActionLog.create({ actorId: user.id, actorRole: user.role, organizationId: user.organizationId, timestamp: new Date(), ...fields });
}

