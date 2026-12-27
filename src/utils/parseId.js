const INT4_MAX = 2147483647;

function parsePositiveIntId(raw) {
    if (typeof raw === 'number') {
        return Number.isInteger(raw) && raw >= 1 && raw <= INT4_MAX ? raw : null;
    }
    if (typeof raw !== 'string') {
        return null;
    }
    if (!/^[1-9]\d*$/.test(raw)) {
        return null;
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > INT4_MAX) {
        return null;
    }
    return parsed;
}

module.exports = { parsePositiveIntId, INT4_MAX };