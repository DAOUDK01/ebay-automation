import { Schema, model } from "mongoose";
import { DEFAULT_TIMES, SHIFTS } from "./shifts";

const times = (d: { start: string; end: string }) => ({ start: { type: String, default: d.start }, end: { type: String, default: d.end } });

const settingsSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    morning: times(DEFAULT_TIMES.morning),
    evening: times(DEFAULT_TIMES.evening),
    /** minutes after the start that still count as on time */
    lateAfterMin: { type: Number, default: 10 },
    /** this long without a WATI reply, an opened chat or a call, while customers wait = not active */
    idleAfterMin: { type: Number, default: 10 },
    /** remind of "we will let you know" after this long */
    promiseAfterHours: { type: Number, default: 5 },
  },
  { timestamps: true },
);
export const TeamSettings = model("TeamSettings", settingsSchema);

/** One person's work in one shift. The shift's times are kept as they were that day. */
const attendanceSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    memberId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** the date the shift started, in Pakistan */
    day: { type: String, required: true },
    shift: { type: String, enum: SHIFTS, required: true },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    closesAt: { type: Date, required: true },
    lateMin: { type: Number, default: 0 },
    /** more than one when they went out and came back */
    periods: [
      new Schema(
        {
          in: { type: Date, required: true },
          out: { type: Date, default: null },
          /** where they were at that check-in, if they shared it: `accuracy` in metres, `at` when it was read */
          place: { type: new Schema({ lat: Number, lng: Number, accuracy: Number, at: Date }, { _id: false }), default: undefined },
          /** why there is no place: "denied" (they said no) or "unavailable" */
          placeError: { type: String, default: undefined },
          /** checked in on a "phone" or a "computer", as far as the browser says */
          device: { type: String, default: undefined },
        },
        { _id: false },
      ),
    ],
    /** the check-in they are working on; null after a check-out, or once a forgotten one was given up */
    openSince: { type: Date, default: null },
    /** last mouse or keyboard use in the Hub while checked in */
    lastSeenAt: { type: Date, default: null },
  },
  { timestamps: true },
);
attendanceSchema.index({ memberId: 1, day: 1, shift: 1 }, { unique: true });
attendanceSchema.index({ userId: 1, day: 1 });
export const Attendance = model("Attendance", attendanceSchema);
