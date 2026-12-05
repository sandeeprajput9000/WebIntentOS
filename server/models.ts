import mongoose, { Schema } from 'mongoose';

const userSchema = new Schema({
  name: { type: String, required: true }, email: { type: String, required: true, lowercase: true, unique: true, index: true },
  passwordHash: { type: String, required: true }, role: { type: String, enum: ['ADMIN', 'IT_MANAGER', 'ENGINEER', 'EMPLOYEE'], required: true },
  department: { type: String, default: 'IT' }, organizationId: { type: String, required: true, index: true }, isActive: { type: Boolean, default: true },
}, { timestamps: true });

const engineerSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true }, organizationId: { type: String, required: true, index: true }, skills: [String], department: String,
  availability: { type: String, enum: ['available', 'busy', 'away'], default: 'available' }, maximumCapacity: { type: Number, default: 6 }, activeTicketCount: { type: Number, default: 0 },
}, { timestamps: true });

const commentSchema = new Schema({ authorId: { type: Schema.Types.ObjectId, ref: 'User' }, authorName: String, body: String, workflowId: String, createdAt: { type: Date, default: Date.now } }, { _id: true });
const ticketSchema = new Schema({
  ticketNumber: { type: String, required: true, index: true }, title: { type: String, required: true }, description: String,
  category: { type: String, enum: ['network', 'hardware', 'software', 'access', 'email', 'infrastructure', 'other'], required: true },
  priority: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' },
  status: { type: String, enum: ['open', 'in_progress', 'waiting', 'resolved', 'closed'], default: 'open' },
  requesterId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true }, assigneeId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true }, assignmentWorkflowId: String, originWorkflowId: { type: String, unique: true, sparse: true },
  department: { type: String, required: true, index: true }, slaDueAt: { type: Date, required: true, index: true }, comments: [commentSchema], organizationId: { type: String, required: true, index: true },
}, { timestamps: true });
ticketSchema.index({ organizationId: 1, status: 1, priority: 1, category: 1, createdAt: -1 });
ticketSchema.index({ organizationId: 1, ticketNumber: 1 }, { unique: true });

const stepSchema = new Schema({ id: String, tool: String, label: String, status: { type: String, enum: ['pending', 'running', 'completed', 'failed', 'skipped'], default: 'pending' }, result: Schema.Types.Mixed, error: String, startedAt: Date, completedAt: Date }, { _id: false });
const workflowSchema = new Schema({
  workflowId: { type: String, unique: true, index: true }, userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true }, organizationId: { type: String, required: true, index: true },
  originalCommand: String, intent: String, title: String, summary: String, riskLevel: String, requiresApproval: Boolean,
  plan: { actions: [Schema.Types.Mixed], ui: Schema.Types.Mixed }, steps: [stepSchema], clarification: String,
  approvalStatus: { type: String, enum: ['not_required', 'pending', 'approved', 'rejected'], default: 'not_required' },
  executionStatus: { type: String, enum: ['draft', 'awaiting_approval', 'queued', 'running', 'completed', 'partially_completed', 'failed', 'cancelled'], default: 'draft' },
  idempotencyKey: String, startedAt: Date, completedAt: Date, finalResult: Schema.Types.Mixed,
}, { timestamps: true });
workflowSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });

const actionLogSchema = new Schema({
  actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true }, actorRole: String, organizationId: { type: String, required: true, index: true },
  command: String, workflowId: { type: String, index: true }, actionName: String, targetType: String, targetId: String,
  previousState: Schema.Types.Mixed, newState: Schema.Types.Mixed, status: { type: String, enum: ['success', 'failure', 'blocked'], required: true }, errorDetails: String,
  approvalInformation: Schema.Types.Mixed, timestamp: { type: Date, default: Date.now, index: true },
}, { timestamps: true });

const reportSchema = new Schema({ reportId: { type: String, unique: true }, workflowId: { type: String, unique: true, sparse: true }, createdBy: { type: Schema.Types.ObjectId, ref: 'User' }, organizationId: String, reportType: String, generatedAt: { type: Date, default: Date.now }, snapshot: Schema.Types.Mixed }, { timestamps: true });

export const User = mongoose.models.User || mongoose.model('User', userSchema);
export const Engineer = mongoose.models.Engineer || mongoose.model('Engineer', engineerSchema);
export const Ticket = mongoose.models.Ticket || mongoose.model('Ticket', ticketSchema);
export const WorkflowRun = mongoose.models.WorkflowRun || mongoose.model('WorkflowRun', workflowSchema);
export const ActionLog = mongoose.models.ActionLog || mongoose.model('ActionLog', actionLogSchema);
export const Report = mongoose.models.Report || mongoose.model('Report', reportSchema);

