import { Schema, type InferSchemaType, type Types } from "mongoose";
import { defineModel } from "./define";

/**
 * A disciplinary case, following the fair procedure the Employment Act 2007
 * (s.41) asks for: the employee is told the allegation in writing, answers
 * it, is heard with a colleague or union rep beside them, and only then is a
 * decision made, which they may appeal.
 *
 *   response   show-cause letter issued; waiting for the employee's written answer
 *   hearing    hearing scheduled (or about to be)
 *   decided    outcome recorded; the employee may appeal within APPEAL_DAYS
 *   appeal     appeal lodged; decided by someone other than the first decision-maker
 *   closed     no appeal in time, appeal decided, or closed with no action
 */

export const CASE_STAGES = ["response", "hearing", "decided", "appeal", "closed"] as const;
export type CaseStage = (typeof CASE_STAGES)[number];

export const OUTCOMES = ["no_action", "verbal_warning", "written_warning", "final_warning", "suspension", "dismissal"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const CATEGORIES = ["absence", "lateness", "misconduct", "gross_misconduct", "performance", "policy_breach", "other"] as const;

const CaseSchema = new Schema(
  {
    number: { type: String, required: true, unique: true }, // DC-2026-0001
    employeeId: { type: Schema.Types.ObjectId, ref: "Employee", required: true, index: true },
    employeeName: { type: String, required: true },
    jobTitle: { type: String, required: true },
    departmentId: { type: Schema.Types.ObjectId, ref: "Department", required: true },
    managerPath: { type: [Schema.Types.ObjectId], default: [], index: true },
    category: { type: String, enum: CATEGORIES, required: true },
    incidentDate: { type: String, required: true }, // ISO date
    /** What the employee is said to have done, in plain words. This is what the letter quotes. */
    allegation: { type: String, required: true },
    /** Evidence and notes for HR and the panel (not in the letter). */
    evidence: { type: String, default: "" },
    openedById: { type: String, required: true },
    openedByName: { type: String, required: true },
    stage: { type: String, enum: CASE_STAGES, default: "response", index: true },
    showCause: {
      type: new Schema({ issuedAt: Date, respondBy: String }, { _id: false }),
      required: true,
    },
    response: { type: new Schema({ text: String, at: Date }, { _id: false }), default: null },
    hearing: {
      type: new Schema(
        {
          at: Date,
          where: String,
          panel: { type: [{ employeeId: Schema.Types.ObjectId, name: String, _id: false }], default: [] },
          /** Who the employee brings: a colleague or shop-floor union representative. */
          companion: { type: String, default: "" },
          notes: { type: String, default: "" },
          scheduledByName: String,
        },
        { _id: false },
      ),
      default: null,
    },
    outcome: {
      type: new Schema(
        {
          decision: { type: String, enum: OUTCOMES },
          reason: String,
          suspensionDays: Number,
          /** Warnings lapse: written after 6 months, final after 12. */
          expiresOn: String,
          decidedById: String,
          decidedByName: String,
          decidedAt: Date,
          appealBy: String,
        },
        { _id: false },
      ),
      default: null,
    },
    appeal: {
      type: new Schema(
        {
          grounds: String,
          at: Date,
          result: { type: String, enum: ["upheld", "reduced", "overturned"] },
          newDecision: { type: String, enum: OUTCOMES },
          reason: String,
          decidedByName: String,
          decidedAt: Date,
        },
        { _id: false },
      ),
      default: null,
    },
    history: { type: [{ stage: String, at: Date, byName: String, note: String, _id: false }], default: [] },
  },
  { timestamps: true },
);
CaseSchema.index({ "hearing.panel.employeeId": 1 });

export type CaseRecord = InferSchemaType<typeof CaseSchema>;
export type CaseDoc = CaseRecord & { _id: Types.ObjectId };
export const DisciplinaryCase = defineModel<CaseRecord>("DisciplinaryCase", CaseSchema);
