function rejectProfilePhotoChange(_req, res) {
  return res.status(410).json({
    status: 'error',
    message: 'Profile photos cannot be changed in ORBIT. Google-linked users can update theirs through Google Account settings.',
  });
}

module.exports = { rejectProfilePhotoChange };
