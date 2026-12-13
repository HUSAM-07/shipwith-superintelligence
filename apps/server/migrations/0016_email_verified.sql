-- Whether anyone has proven they own accounts.email. Password signups don't (no verification step),
-- so until then the account can't claim owner perks (SHARED_KEY_EMAILS), and a Google / Apple
-- sign-in with that email takes the account over from whoever set the password (see auth.ts).
ALTER TABLE accounts ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;

-- Google / Apple-only accounts, and any account with a linked identity on the same email, already
-- proved it at the provider.
UPDATE accounts SET email_verified = 1
WHERE password_hash = '!'
   OR EXISTS (SELECT 1 FROM identities i WHERE i.account_id = accounts.id AND lower(i.email) = accounts.email);
