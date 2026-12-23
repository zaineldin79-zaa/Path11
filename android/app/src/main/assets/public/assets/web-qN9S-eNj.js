import { t as WebPlugin } from "./index-BAKl3RAe.js";
// node_modules/@capgo/capacitor-secure-storage/dist/esm/web.js
var DEFAULT_PREFIX = "capgo_secure_storage_";
/**
* Web fallback implementation backed by `window.localStorage` scoped by prefix.
*
* Note: Web `localStorage` is NOT hardware-encrypted and should only be used
* for development, testing, or non-sensitive browser fallbacks.
*/
var SecureStorageWeb = class extends WebPlugin {
	constructor() {
		super(...arguments);
		this.keyPrefix = DEFAULT_PREFIX;
	}
	getStorage() {
		if (typeof window === "undefined" || !window.localStorage) throw this.unavailable("localStorage is not available in this environment.");
		return window.localStorage;
	}
	resolvePrefix(prefix) {
		return prefix !== void 0 ? prefix : this.keyPrefix;
	}
	assertValidKey(key) {
		if (typeof key !== "string" || key.length === 0) throw new Error("Missing or empty required parameter: key");
	}
	async set(options) {
		this.assertValidKey(options.key);
		if (typeof options.value !== "string") throw new Error("Missing required parameter: value");
		const storage = this.getStorage();
		const prefix = this.resolvePrefix(options.prefix);
		storage.setItem(`${prefix}${options.key}`, options.value);
	}
	async get(options) {
		this.assertValidKey(options.key);
		const storage = this.getStorage();
		const prefix = this.resolvePrefix(options.prefix);
		const value = storage.getItem(`${prefix}${options.key}`);
		return { value: value !== null && value !== void 0 ? value : null };
	}
	async remove(options) {
		this.assertValidKey(options.key);
		const storage = this.getStorage();
		const prefix = this.resolvePrefix(options.prefix);
		storage.removeItem(`${prefix}${options.key}`);
	}
	async clear(options) {
		const storage = this.getStorage();
		const prefix = this.resolvePrefix(options === null || options === void 0 ? void 0 : options.prefix);
		const toRemove = [];
		for (let i = 0; i < storage.length; i++) {
			const fullKey = storage.key(i);
			if (fullKey === null || fullKey === void 0 ? void 0 : fullKey.startsWith(prefix)) toRemove.push(fullKey);
		}
		for (const fullKey of toRemove) storage.removeItem(fullKey);
	}
	async keys(options) {
		const storage = this.getStorage();
		const prefix = this.resolvePrefix(options === null || options === void 0 ? void 0 : options.prefix);
		const result = [];
		for (let i = 0; i < storage.length; i++) {
			const fullKey = storage.key(i);
			if (fullKey === null || fullKey === void 0 ? void 0 : fullKey.startsWith(prefix)) result.push(fullKey.slice(prefix.length));
		}
		return { keys: result };
	}
	async setKeyPrefix(options) {
		if (typeof options.prefix !== "string") throw new Error("Missing required parameter: prefix");
		this.keyPrefix = options.prefix;
	}
	async getKeyPrefix() {
		return { prefix: this.keyPrefix };
	}
	async getPluginVersion() {
		return { version: "web" };
	}
};
export { SecureStorageWeb };
