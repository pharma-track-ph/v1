// User Model - Encapsulates all DB operations for the users table
const db     = require('../config/db');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const User = {
    /** Find a user by email (used during login). */
    findByEmail: async (email) => {
        const [rows] = await db.query(
            'SELECT * FROM users WHERE email = ? AND is_active = 1 LIMIT 1',
            [email]
        );
        return rows[0] || null;
    },

    // Same as findByEmail, but does NOT filter by is_active
    findByEmailIncludingInactive: async (email) => {
        const [rows] = await db.query(
            'SELECT * FROM users WHERE email = ? LIMIT 1',
            [email]
        );
        return rows[0] || null;
    },

    /** The active user holding this ID Number, with the password hash (used at login). */
    findActiveByIdNumber: async (idNumber) => {
        const [rows] = await db.query(
            'SELECT * FROM users WHERE id_number = ? AND is_active = 1 LIMIT 1',
            [idNumber]
        );
        return rows[0] || null;
    },

    /** Who holds this ID Number (no password hash). Used to check an approver. */
    findByIdNumber: async (idNumber) => {
        const [rows] = await db.query(
            'SELECT id, name, role, is_active FROM users WHERE id_number = ? LIMIT 1',
            [idNumber]
        );
        return rows[0] || null;
    },

    /** Gives a user a NEW random ID Number (the old one stops working at once). Returns the new number. */
    regenerateIdNumber: async (id) => {
        for (let attempt = 0; ; attempt++) {
            const idNumber = String(crypto.randomInt(100000, 1000000));
            try {
                const [result] = await db.query('UPDATE users SET id_number = ? WHERE id = ?', [idNumber, id]);
                return result.affectedRows ? idNumber : null;
            } catch (err) {
                if (err.code === 'ER_DUP_ENTRY' && attempt < 9) continue;
                throw err;
            }
        }
    },

    findById: async (id) => {
        const [rows] = await db.query(
            'SELECT id, name, email, role, is_active, avatar, created_at FROM users WHERE id = ? LIMIT 1',
            [id]
        );
        return rows[0] || null;
    },

    // A person's OWN ID Number (Edit Profile > Show). Never used to look up anyone else's.
    getIdNumber: async (id) => {
        const [rows] = await db.query('SELECT id_number FROM users WHERE id = ? AND is_active = 1 LIMIT 1', [id]);
        return rows[0] ? rows[0].id_number : null;
    },

    // Same as findById, but INCLUDES the password hash
    findByIdWithPassword: async (id) => {
        const [rows] = await db.query(
            'SELECT * FROM users WHERE id = ? LIMIT 1',
            [id]
        );
        return rows[0] || null;
    },

    // The ID Number is only selected for the Owner's User Management view (it is a secret: it approves voids)
    findAll: async ({ includeIdNumber = false } = {}) => {
        const [rows] = await db.query(
            `SELECT id, name, email, role, is_active, avatar, created_at${includeIdNumber ? ', id_number' : ''} FROM users ORDER BY created_at DESC`
        );
        return rows;
    },

    // Every new account gets a random, unique 6-digit ID Number (100000 to 999999)
    create: async ({ name, email, password, role }) => {
        const hash = await bcrypt.hash(password, 12);
        for (let attempt = 0; ; attempt++) {
            const idNumber = String(crypto.randomInt(100000, 1000000));
            try {
                const [result] = await db.query(
                    'INSERT INTO users (name, email, password, role, id_number) VALUES (?, ?, ?, ?, ?)',
                    [name, email, hash, role, idNumber]
                );
                return result.insertId;
            } catch (err) {
                // another account already has this random number: draw a new one
                if (err.code === 'ER_DUP_ENTRY' && /id_number/.test(err.sqlMessage || err.message || '') && attempt < 9) continue;
                throw err;
            }
        }
    },

    update: async (id, { name, email, role, is_active }) => {
        const [result] = await db.query(
            'UPDATE users SET name = ?, email = ?, role = ?, is_active = ? WHERE id = ?',
            [name, email, role, is_active, id]
        );
        return result.affectedRows;
    },

    updatePassword: async (id, newPassword) => {
        const hash = await bcrypt.hash(newPassword, 12);
        const [result] = await db.query(
            'UPDATE users SET password = ? WHERE id = ?',
            [hash, id]
        );
        return result.affectedRows;
    },

    softDelete: async (id) => {
        const [result] = await db.query(
            'UPDATE users SET is_active = 0 WHERE id = ?',
            [id]
        );
        return result.affectedRows;
    },

    // Restores a deactivated account.
    reactivate: async (id, newPassword) => {
        if (newPassword) {
            const hash = await bcrypt.hash(newPassword, 12);
            const [result] = await db.query(
                'UPDATE users SET is_active = 1, password = ? WHERE id = ?',
                [hash, id]
            );
            return result.affectedRows;
        }
        const [result] = await db.query('UPDATE users SET is_active = 1 WHERE id = ?', [id]);
        return result.affectedRows;
    },

    comparePassword: async (plain, hash) => {
        return bcrypt.compare(plain, hash);
    },

    // Password reset (OTP) - The OTP itself is NEVER stored
    setResetOtp: async (id, otpHash, expiresAt) => {
        await db.query(
            'UPDATE users SET reset_otp_hash = ?, reset_otp_expires_at = ?, reset_otp_attempts = 0 WHERE id = ?',
            [otpHash, expiresAt, id]
        );
    },

    incrementOtpAttempts: async (id) => {
        await db.query('UPDATE users SET reset_otp_attempts = reset_otp_attempts + 1 WHERE id = ?', [id]);
    },

    clearResetOtp: async (id) => {
        await db.query(
            'UPDATE users SET reset_otp_hash = NULL, reset_otp_expires_at = NULL, reset_otp_attempts = 0 WHERE id = ?',
            [id]
        );
    },

    // Email change (OTP) - The pending code/target/new-email itself is now kept...
    updateEmail: async (id, newEmail) => {
        const [result] = await db.query('UPDATE users SET email = ? WHERE id = ?', [newEmail, id]);
        return result.affectedRows;
    },

    // Self-service profile update (name + avatar) - Cashiers are only ever allowed...
    updateProfile: async (id, { name, avatar }) => {
        const [result] = await db.query(
            'UPDATE users SET name = ?, avatar = ? WHERE id = ?',
            [name, avatar, id]
        );
        return result.affectedRows;
    }
};

module.exports = User;
