const nodemailer = require('nodemailer');

function getEmailConfiguration() {
  const user = (process.env.GMAIL_USER || '').trim();
  const password = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  const configuredBaseUrl = (process.env.APP_BASE_URL || '').trim();
  if (!user || !password || !configuredBaseUrl) {
    const error = new Error('Password reset email configuration is incomplete.');
    error.code = 'EMAIL_CONFIGURATION_MISSING';
    throw error;
  }

  let baseUrl;
  try {
    baseUrl = new URL(configuredBaseUrl);
  } catch {
    const error = new Error('APP_BASE_URL must be an absolute HTTP(S) URL.');
    error.code = 'INVALID_APP_BASE_URL';
    throw error;
  }
  const isLocalDevelopmentUrl = process.env.NODE_ENV !== 'production'
    && ['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname);
  if (
    !['http:', 'https:'].includes(baseUrl.protocol)
    || (baseUrl.protocol !== 'https:' && !isLocalDevelopmentUrl)
    || baseUrl.username
    || baseUrl.password
    || baseUrl.pathname !== '/'
    || baseUrl.search
    || baseUrl.hash
  ) {
    const error = new Error('APP_BASE_URL must be a trusted application origin.');
    error.code = 'INVALID_APP_BASE_URL';
    throw error;
  }

  return { user, password, baseUrl };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendPasswordResetEmail({ email, firstName, token }) {
  const config = getEmailConfiguration();
  const resetUrl = new URL('/reset-password', config.baseUrl);
  resetUrl.searchParams.set('token', token);
  const resetLink = resetUrl.toString();
  const greetingName = typeof firstName === 'string' && firstName.trim()
    ? firstName.trim()
    : 'there';
  const safeGreetingName = escapeHtml(greetingName);
  const safeResetLink = escapeHtml(resetLink);
  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: {
      user: config.user,
      pass: config.password,
    },
  });

  return transporter.sendMail({
    from: {
      name: 'CSPC ORBIT',
      address: config.user,
    },
    to: email,
    subject: 'Reset Your CSPC ORBIT Password',
    text: [
      `Hello ${greetingName},`,
      '',
      'A password reset was requested for your CSPC ORBIT account.',
      `Reset Password: ${resetLink}`,
      '',
      'This link expires in 15 minutes. If you did not request a reset, you can ignore this email.',
    ].join('\n'),
    html: `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:32px 16px;background:#f4f7fb;font-family:Arial,sans-serif;color:#172033;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr><td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border:1px solid #dfe6ef;border-radius:16px;">
          <tr><td style="padding:32px;">
            <p style="margin:0 0 8px;color:#2563eb;font-size:13px;font-weight:bold;letter-spacing:1px;">CSPC ORBIT</p>
            <h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;">Reset your password</h1>
            <p style="margin:0 0 16px;">Hello ${safeGreetingName},</p>
            <p style="margin:0 0 24px;line-height:1.6;">A password reset was requested for your CSPC ORBIT account. Use the button below to choose a new password.</p>
            <p style="margin:0 0 24px;">
              <a href="${safeResetLink}" style="display:inline-block;padding:13px 22px;border-radius:10px;background:#2563eb;color:#ffffff;font-weight:bold;text-decoration:none;">Reset Password</a>
            </p>
            <p style="margin:0 0 12px;color:#526174;font-size:14px;line-height:1.6;">This link expires in 15 minutes. If you did not request a password reset, you can ignore this email; your password will not change.</p>
            <p style="margin:0;color:#526174;font-size:13px;line-height:1.6;word-break:break-all;">If the button does not work, copy and paste this link:<br><a href="${safeResetLink}" style="color:#2563eb;">${safeResetLink}</a></p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`,
  });
}

module.exports = { sendPasswordResetEmail };
