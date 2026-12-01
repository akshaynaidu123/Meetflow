import mongoose from "mongoose";

const { Schema, model } = mongoose;

const userSchema = new Schema({
  displayName: { type: String, required: true, trim: true, maxlength: 60 },
  email: { type: String, default: undefined, unique: true, sparse: true, index: true },
  passwordHash: { type: String, default: undefined },
  googleId: { type: String, default: undefined, unique: true, sparse: true },
  verifiedAt: { type: Date, required: true },
  termsAcceptedAt: { type: Date, default: undefined },
  avatar: {
    provider: { type: String, enum: ["cloudinary"], default: undefined },
    publicId: { type: String, default: undefined },
    url: { type: String, default: undefined }
  }
}, { timestamps: true });

const otpSchema = new Schema({
  identity: { type: String, required: true },
  intent: { type: String, enum: ["login", "register"], required: true },
  codeHash: { type: String, required: true },
  displayName: { type: String, default: "" },
  passwordHash: { type: String, default: undefined },
  termsAcceptedAt: { type: Date, default: undefined },
  attempts: { type: Number, default: 0 },
  sendCount: { type: Number, default: 0 },
  windowStarted: { type: Date, required: true },
  sentAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 } }
});
otpSchema.index({ identity: 1, intent: 1 }, { unique: true });

const passwordResetSchema = new Schema({
  identity: { type: String, required: true, unique: true, index: true },
  tokenHash: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 } }
});

const pollOptionSchema = new Schema({
  text: { type: String, required: true, trim: true, maxlength: 100 },
  voters: [{ type: Schema.Types.ObjectId, ref: "MeetflowUser" }]
}, { _id: false });

const pollSchema = new Schema({
  question: { type: String, required: true, trim: true, maxlength: 200 },
  options: { type: [pollOptionSchema], validate: value => value.length >= 2 && value.length <= 8 },
  voters: [{ type: Schema.Types.ObjectId, ref: "MeetflowUser" }],
  active: { type: Boolean, default: true },
  created_at: { type: Date, default: Date.now }
});

const meetingSchema = new Schema({
  code: { type: String, required: true, unique: true, index: true },
  owner: { type: Schema.Types.ObjectId, ref: "MeetflowUser", required: true, index: true },
  title: { type: String, required: true, maxlength: 160 },
  description: { type: String, default: "", maxlength: 4000 },
  scheduled_at: { type: String, default: null },
  duration_minutes: { type: Number, min: 5, max: 720, default: 30 },
  status: { type: String, enum: ["scheduled", "ready", "cancelled", "ended"], default: "ready" },
  endedAt: { type: Date, default: undefined },
  endedBy: { type: Schema.Types.ObjectId, ref: "MeetflowUser", default: undefined },
  endReason: { type: String, enum: ["host_ended"], default: undefined },
  notes: { type: String, default: "", maxlength: 20000 },
  polls: { type: [pollSchema], default: [] },
  created_at: { type: Date, default: Date.now }
});

export const User = model("MeetflowUser", userSchema);
export const OtpChallenge = model("MeetflowOtpChallenge", otpSchema);
export const PasswordReset = model("MeetflowPasswordReset", passwordResetSchema);
export const Meeting = model("MeetflowMeeting", meetingSchema);
