const User = require("../models/user");

async function handleGetAllUsers(req, res) {
  const allDbUsers = await User.find({});
  return res.json(allDbUsers);
}

async function handleGetUserById(req, res) {
  const user = await User.findById(req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  return res.json(user);
}

async function handleUpdateUserById(req, res) {
  // WHY: map API field names to schema field names explicitly. Never pass
  // `req.body` straight to `findByIdAndUpdate`; that lets a client set fields
  // you did not intend (mass assignment).
  const mapping = {
    first_name: "firstName",
    last_name: "lastName",
    email: "email",
    gender: "gender",
    job_title: "jobTitle",
  };

  const updates = {};
  for (const [input, field] of Object.entries(mapping)) {
    if (req.body[input] !== undefined) updates[field] = req.body[input];
  }

  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: "Provide at least one field to update" });
  }

  const user = await User.findByIdAndUpdate(req.params.id, updates, {
    new: true,
    runValidators: true,
  });
  if (!user) return res.status(404).json({ error: "User not found" });
  return res.json(user);
}

async function handleDeleteUserById(req, res) {
  const user = await User.findByIdAndDelete(req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  return res.status(204).send();
}

async function handleCreateNewUser(req, res) {
  const body = req.body || {};
  const required = ["first_name", "last_name", "email", "gender", "job_title"];
  const missing = required.filter((field) => !body[field]);

  if (missing.length) {
    return res.status(400).json({ error: "Missing required fields", fields: missing });
  }

  try {
    const result = await User.create({
      firstName: body.first_name,
      lastName: body.last_name,
      email: body.email,
      gender: body.gender,
      jobTitle: body.job_title,
    });
    return res.status(201).json({ msg: "Success", id: result._id });
  } catch (error) {
    // WHY: a duplicate email is a client error, not a 500. MongoDB uses code 11000.
    if (error.code === 11000) {
      return res.status(409).json({ error: "Email already exists" });
    }
    throw error;
  }
}

module.exports = {
  handleGetAllUsers,
  handleGetUserById,
  handleUpdateUserById,
  handleDeleteUserById,
  handleCreateNewUser,
};
