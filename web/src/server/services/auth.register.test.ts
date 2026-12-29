import { describe, it, expect } from 'vitest';
import {
  mockLogger,
  mockAuditLog,
  mockAuditLogWithClient,
  mockCreateToken,
  mockSendVerificationEmail,
  mockSendPilotInviteRedeemedEmail,
  context,
} from '@/test/auth-service-setup';
import { mockDbQuery, mockClientQuery, setupMockClient, createMockUserRow } from '@/test/dal-helpers';
import { register } from './auth';

describe('auth service', () => {
  describe('register', () => {
    it('creates user, session, legal acceptances in transaction', async () => {
      // findUserByEmail returns null (no existing user)
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [userRow] })  // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })  // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })  // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })  // legal acceptance 3
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })  // session count
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] })  // session insert
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      const result = await register('new@example.com', 'Password1', context);

      // Email comes from the mocked user row, not the request
      expect(result).toMatchObject({
        success: true,
        user: { email: 'test@example.com' },
        token: expect.any(String),
      });
      expect(mockClient.release).toHaveBeenCalled();
      // All writes ride one transaction: BEGIN first, COMMIT last
      expect(mockClientQuery.mock.calls[0][0]).toBe('BEGIN');
      expect(mockClientQuery.mock.calls[7][0]).toBe('COMMIT');
    });

    it('returns email_exists when user already registered', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockUserRow()] });

      const result = await register('existing@example.com', 'Password1', context);

      expect(result).toEqual({ success: false, error: 'email_exists' });
    });

    it('rolls back transaction on failure', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockRejectedValueOnce(new Error('insert failed'))  // createUserWithClient
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      await expect(register('new@example.com', 'Password1', context))
        .rejects.toThrow('insert failed');
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('returns email_exists on unique constraint violation (TOCTOU race)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail — no user (race window)

      const mockClient = setupMockClient();
      const pgError = new Error('duplicate key value violates unique constraint');
      Object.assign(pgError, { code: '23505' });

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockRejectedValueOnce(pgError)       // createUserWithClient — unique violation
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      const result = await register('race@example.com', 'Password1', context);

      expect(result).toEqual({ success: false, error: 'email_exists' });
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('fires audit logs inside the transaction via logWithClient (Rule 9)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [userRow] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's-1' }] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      mockCreateToken.mockResolvedValueOnce('token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      await register('new@example.com', 'Password1', context);

      // REGISTER and LEGAL_CONSENT_ACCEPTED should both be called via logWithClient
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({ action: 'REGISTER' })
      );
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({ action: 'LEGAL_CONSENT_ACCEPTED' })
      );
    });

    it('does not fail registration if verification email fails', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      setupMockClient();
      const userRow = createMockUserRow();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [userRow] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's-1' }] })
        .mockResolvedValueOnce({ rows: [] });

      mockCreateToken.mockRejectedValueOnce(new Error('token creation failed'));

      const result = await register('new@example.com', 'Password1', context);

      // Registration should still succeed, and no email is sent without a token
      expect(result).toMatchObject({ success: true });
      expect(mockSendVerificationEmail).not.toHaveBeenCalled();
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
        userId: 'test-user-id', action: 'EMAIL_VERIFICATION_SENT', status: 'FAILURE',
        metadata: { reason: 'token_or_email_failed' }, ...context,
      });
    });

    it('logs verification email failures (including non-Error rejections) without failing registration', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [createMockUserRow()] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's-1' }] })
        .mockResolvedValueOnce({ rows: [] });

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockRejectedValueOnce('resend 503');

      const result = await register('new@example.com', 'Password1', context);

      expect(result.success).toBe(true);
      expect(mockSendVerificationEmail).toHaveBeenCalledWith('new@example.com', 'verification-token');
      const [logContext, message] = mockLogger.error.mock.calls[0] as [Record<string, unknown>, string];
      expect(message).toBe('Failed to send verification email');
      expect(logContext).toMatchObject({ source: 'service_auth', errorType: 'verification_email_failed' });
      expect((logContext.err as Error).message).toBe('resend 503');
      // PII: the email address must not appear in the log context or the audit row
      expect(JSON.stringify(logContext)).not.toContain('new@example.com');
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ action: 'EMAIL_VERIFICATION_SENT', status: 'FAILURE' })
      );
      expect(JSON.stringify(mockAuditLog.mock.calls)).not.toContain('new@example.com');
    });

    it('records legal acceptances with null IP and user agent when the request context lacks them', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      setupMockClient();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [createMockUserRow()] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's-1' }] })
        .mockResolvedValueOnce({ rows: [] });
      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      const result = await register('new@example.com', 'Password1', {});

      expect(result.success).toBe(true);
      const legalInserts = mockClientQuery.mock.calls.filter(
        ([sql]) => typeof sql === 'string' && sql.includes('INSERT INTO legal_acceptances')
      );
      expect(legalInserts).toHaveLength(3);
      for (const [, params] of legalInserts) {
        const [userId, , , ip, userAgent] = params as unknown[];
        expect(userId).toBe('test-user-id');
        expect(ip).toBeNull();
        expect(userAgent).toBeNull();
      }
    });

    it('logs successful registration at info level', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      setupMockClient();
      const userRow = createMockUserRow();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [userRow] })  // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      const result = await register('new@example.com', 'Password1', context);
      expect(result.success).toBe(true);
      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'service_auth', userId: expect.any(String) }),
        'Registration successful'
      );
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
        userId: 'test-user-id', action: 'EMAIL_VERIFICATION_SENT', status: 'SUCCESS', metadata: undefined, ...context,
      });
      expect(mockSendVerificationEmail).toHaveBeenCalledBefore(mockAuditLog);
    });

    it.each([null, 'new@example.com'])('redeems a beta invite bound to %s and audits redemption', async (invitedEmail) => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const inviteCodeRow = {
        id: 'code-1',
        code: 'ABCD1234',
        type: 'beta' as const,
        invited_email: invitedEmail,
        organization_id: null,
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                   // BEGIN
        .mockResolvedValueOnce({ rows: [inviteCodeRow] })      // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })            // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })    // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })    // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })    // legal acceptance 3
        .mockResolvedValueOnce({ rows: [] });                   // markCodeAsUsed
      if (invitedEmail) mockClientQuery.mockResolvedValueOnce({ rows: [{ tester_role: 'pt' }] });
      mockClientQuery
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })    // session count
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] }) // session insert
        .mockResolvedValueOnce({ rows: [] });                  // COMMIT

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);
      mockSendPilotInviteRedeemedEmail.mockRejectedValueOnce(new Error('email unavailable'));

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'ABCD1234',
      });

      // The operator notice is sent for pilot invites only, and its failure must not fail signup.
      expect(result.success).toBe(true);
      if (invitedEmail) {
        expect(mockSendPilotInviteRedeemedEmail).toHaveBeenCalledExactlyOnceWith('pt', userRow.id);
      } else {
        expect(mockSendPilotInviteRedeemedEmail).not.toHaveBeenCalled();
      }
      expect(mockClient.release).toHaveBeenCalled();

      // Verify markCodeAsUsed was called (7th client query = UPDATE invite_codes)
      expect(mockClientQuery.mock.calls[6][0]).toContain('UPDATE invite_codes');
      if (invitedEmail) {
        expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('UPDATE pilot_access'), [
          'code-1', userRow.id,
        ]);
      }
      // Only recruiters get the demo cases.
      expect(mockClientQuery).not.toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO patients'), expect.anything(),
      );

      // Verify INVITE_CODE_REDEEMED audit was logged via logWithClient
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          action: 'INVITE_CODE_REDEEMED',
          metadata: { codeId: 'code-1' },
        })
      );
    });

    describe('with a recruiter invite', () => {
      function arrangeRecruiterSignup(failingNoteType?: string) {
        mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail
        const mockClient = setupMockClient();
        const userRow = createMockUserRow();
        mockClientQuery.mockImplementation((...args) => {
          const [sql, params] = args as [string, unknown[]];
          if (sql.includes('FROM invite_codes')) {
            return Promise.resolve({ rows: [{
              id: 'code-1', code: 'ABCD1234', type: 'beta', invited_email: 'new@example.com',
              organization_id: null, created_by: 'admin-user', used_by: null, used_at: null,
              expires_at: new Date(Date.now() + 86_400_000), is_active: true, created_at: new Date(),
            }] });
          }
          if (sql.includes('INSERT INTO users')) return Promise.resolve({ rows: [userRow] });
          if (sql.includes('UPDATE pilot_access')) return Promise.resolve({ rows: [{ tester_role: 'recruiter' }] });
          if (sql.includes('INSERT INTO clinical_notes')) {
            const [, , , , noteType, content, , , modality] = params as string[];
            if (noteType === failingNoteType) return Promise.reject(new Error('insert failed'));
            return Promise.resolve({ rows: [{
              id: `note-${noteType}`, note_type: noteType, content: JSON.parse(content) as unknown, modality,
            }] });
          }
          return Promise.resolve({ rows: [{ id: 'row-1', count: '0' }] });
        });
        return { mockClient, userRow };
      }
      const statements = () => mockClientQuery.mock.calls.map(([sql]) => sql as string);

      it('seeds both demo cases before commit and audits them as system actions', async () => {
        const { mockClient, userRow } = arrangeRecruiterSignup();

        const result = await register('new@example.com', 'Password1', { ...context, inviteCode: 'ABCD1234' });

        expect(result.success).toBe(true);
        expect(statements().filter((sql) => sql.includes('INSERT INTO clinical_notes'))).toHaveLength(2);
        expect(statements().at(-1)).toBe('COMMIT');
        const provenance = { source: 'recruiter_demo_seed', targetUserId: userRow.id };
        expect(mockAuditLogWithClient).toHaveBeenCalledWith(mockClient, {
          userId: null, action: 'PATIENT_CREATED', status: 'SUCCESS',
          metadata: { ...provenance, patientId: 'row-1' },
        });
        for (const noteType of ['initial_eval', 'progress_note']) {
          expect(mockAuditLogWithClient).toHaveBeenCalledWith(mockClient, {
            userId: null, action: 'NOTE_SAVED', status: 'SUCCESS',
            metadata: expect.objectContaining({ ...provenance, noteType, noteId: `note-${noteType}` }) as unknown,
          });
        }
      });

      it('rolls the signup back when seeding fails', async () => {
        arrangeRecruiterSignup('progress_note');

        await expect(
          register('new@example.com', 'Password1', { ...context, inviteCode: 'ABCD1234' }),
        ).rejects.toThrow('insert failed');

        expect(statements()).not.toContain('COMMIT');
        expect(statements().at(-1)).toBe('ROLLBACK');
        expect(mockSendVerificationEmail).not.toHaveBeenCalled();
      });
    });

    it('registers with clinic invite code, joins org, fires ORG_MEMBER_JOINED audit', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const clinicCodeRow = {
        id: 'code-2',
        code: 'CLIN5678',
        type: 'clinic' as const,
        organization_id: 'org-1',
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                   // BEGIN
        .mockResolvedValueOnce({ rows: [clinicCodeRow] })      // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })            // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })    // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })    // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })    // legal acceptance 3
        .mockResolvedValueOnce({ rows: [{ max_seats: 10, name: 'Test Clinic' }] }) // findOrganizationByIdForUpdate
        .mockResolvedValueOnce({ rows: [{ count: '3' }] })    // countBillableSeats
        .mockResolvedValueOnce({ rows: [] })                   // addMember
        .mockResolvedValueOnce({ rows: [] })                   // updateUserOrganization
        .mockResolvedValueOnce({ rows: [] })                   // markCodeAsUsed
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })    // session count
        .mockResolvedValueOnce({ rows: [{ id: 'session-1' }] }) // session insert
        .mockResolvedValueOnce({ rows: [] });                  // COMMIT

      mockCreateToken.mockResolvedValueOnce('verification-token');
      mockSendVerificationEmail.mockResolvedValueOnce(undefined);

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'CLIN5678',
      });

      expect(result).toMatchObject({ success: true, user: { organizationId: 'org-1' } });
      expect(mockClient.release).toHaveBeenCalled();

      // Verify addMember was called (9th client query = INSERT INTO organization_members)
      expect(mockClientQuery.mock.calls[8][0]).toContain('INSERT INTO organization_members');

      // Verify updateUserOrganization was called (10th client query = UPDATE users SET organization_id)
      expect(mockClientQuery.mock.calls[9][0]).toContain('organization_id');

      // Verify ORG_MEMBER_JOINED audit was logged via logWithClient
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          action: 'ORG_MEMBER_JOINED',
          metadata: { organizationId: 'org-1', source: 'registration' },
        })
      );

      // Verify INVITE_CODE_REDEEMED audit was also logged via logWithClient
      expect(mockAuditLogWithClient).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          action: 'INVITE_CODE_REDEEMED',
          metadata: { codeId: 'code-2' },
        })
      );
    });

    it('returns invalid_invite_code when code not found in transaction', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })  // BEGIN
        .mockResolvedValueOnce({ rows: [] })  // findByCodeForUpdate — not found
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'BADCODE1',
      });

      expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        userId: null, action: 'INVITE_CODE_VALIDATION_FAILED', status: 'FAILURE',
        metadata: { codeId: null, reason: 'not_found' },
      }));
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('returns no_seats_available when org is full', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const clinicCodeRow = {
        id: 'code-3',
        code: 'FULL1234',
        type: 'clinic' as const,
        organization_id: 'org-full',
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                   // BEGIN
        .mockResolvedValueOnce({ rows: [clinicCodeRow] })      // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })            // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })    // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })    // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })    // legal acceptance 3
        .mockResolvedValueOnce({ rows: [{ max_seats: 5, name: 'Full Clinic' }] }) // findOrganizationByIdForUpdate
        .mockResolvedValueOnce({ rows: [{ count: '5' }] })    // countBillableSeats — at limit
        .mockResolvedValueOnce({ rows: [] });                  // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'FULL1234',
      });

      expect(result).toEqual({ success: false, error: 'no_seats_available' });
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(
        mockClientQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO organization_members'))
      ).toBe(false);
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('returns invalid_invite_code when code is expired (validateCodeRedeemable fails)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const expiredCodeRow = {
        id: 'code-expired',
        code: 'EXPIRED1',
        type: 'beta' as const,
        organization_id: null,
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() - 1000), // expired
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                 // BEGIN
        .mockResolvedValueOnce({ rows: [expiredCodeRow] })   // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [] });                // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'EXPIRED1',
      });

      expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          action: 'INVITE_CODE_VALIDATION_FAILED',
          metadata: { codeId: 'code-expired', reason: 'expired' },
        })
      );
      expect(mockClient.release).toHaveBeenCalledBefore(mockAuditLog);
    });

    it('returns invalid_invite_code when clinic code has no organizationId', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const clinicCodeNoOrg = {
        id: 'code-no-org',
        code: 'NOORG123',
        type: 'clinic' as const,
        organization_id: null, // clinic code missing org
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                  // BEGIN
        .mockResolvedValueOnce({ rows: [clinicCodeNoOrg] })   // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })           // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })   // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })   // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })   // legal acceptance 3
        .mockResolvedValueOnce({ rows: [] });                 // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'NOORG123',
      });

      expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        userId: null, action: 'INVITE_CODE_VALIDATION_FAILED', status: 'FAILURE',
        metadata: { codeId: 'code-no-org', reason: 'organization_unavailable' },
      }));
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('returns invalid_invite_code when clinic code org not found', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] }); // findUserByEmail

      const mockClient = setupMockClient();
      const userRow = createMockUserRow();
      const clinicCodeRow = {
        id: 'code-bad-org',
        code: 'BADORG12',
        type: 'clinic' as const,
        organization_id: 'org-gone',
        created_by: 'admin-user',
        used_by: null,
        used_at: null,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        is_active: true,
        created_at: new Date(),
      };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })                  // BEGIN
        .mockResolvedValueOnce({ rows: [clinicCodeRow] })     // findByCodeForUpdate
        .mockResolvedValueOnce({ rows: [userRow] })           // createUserWithClient
        .mockResolvedValueOnce({ rows: [{ id: 'la-1' }] })   // legal acceptance 1
        .mockResolvedValueOnce({ rows: [{ id: 'la-2' }] })   // legal acceptance 2
        .mockResolvedValueOnce({ rows: [{ id: 'la-3' }] })   // legal acceptance 3
        .mockResolvedValueOnce({ rows: [] })                  // findOrganizationByIdForUpdate — not found
        .mockResolvedValueOnce({ rows: [] });                 // ROLLBACK

      const result = await register('new@example.com', 'Password1', {
        ...context,
        inviteCode: 'BADORG12',
      });

      expect(result).toEqual({ success: false, error: 'invalid_invite_code' });
      expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        userId: null, action: 'INVITE_CODE_VALIDATION_FAILED', status: 'FAILURE',
        metadata: { codeId: 'code-bad-org', reason: 'organization_unavailable' },
      }));
      expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

  });
});
