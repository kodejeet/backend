const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, trim: true },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      // WHY: schema validation is the last line of defence, not the only one.
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Invalid email address"],
    },
    jobTitle: { type: String, trim: true },
    gender: { type: String, enum: ["male", "female", "other", "prefer_not_to_say"] },
  },
  { timestamps: true }
);

module.exports = mongoose.model("user", userSchema);
