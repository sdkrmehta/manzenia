const mongoose = require("mongoose");
const SupportKnowledgeItem = require("../models/supportKnowledgeItem");
const SupportFoundationService = require("./supportFoundation.service");
const AppError = require("../utils/AppError");
const { supportKnowledgeItemSchema } = require("../validators/support.validator");
const { buildDefaultSupportKnowledgeSeed } = require("../init/supportKnowledgeSeed");
const {
	SUPPORT_KB_CATEGORIES,
	SUPPORT_KB_TYPES,
	SUPPORT_LANGUAGES,
	sanitizeSupportSlug,
} = require("../utils/supportHelpers");

const KB_SEARCH_CACHE_TTL_MS = 30 * 1000;
const KB_SEARCH_CACHE_MAX_ENTRIES = 200;

let kbCacheVersion = 1;
let seededChecked = false;
const searchCache = new Map();

function escapeRegex(value) {
	return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeKeywordArray(input) {
	if (Array.isArray(input)) {
		return Array.from(
			new Set(input.map((k) => String(k || "").trim()).filter(Boolean)),
		).slice(0, 30);
	}
	if (typeof input === "string") {
		return Array.from(
			new Set(
				input
					.split(",")
					.map((k) => k.trim())
					.filter(Boolean),
			),
		).slice(0, 30);
	}
	return [];
}

function serializeTranslationsMap(translations) {
	if (!translations) return {};
	if (translations instanceof Map) {
		const out = {};
		for (const [k, v] of translations.entries()) {
			if (v && (v.title || v.summary || v.content)) {
				out[k] = {
					title: v.title || "",
					summary: v.summary || "",
					content: v.content || "",
					keywords: Array.isArray(v.keywords) ? v.keywords : [],
				};
			}
		}
		return out;
	}
	if (typeof translations === "object") {
		const out = {};
		for (const [k, v] of Object.entries(translations)) {
			if (v && (v.title || v.summary || v.content)) {
				out[k] = {
					title: v.title || "",
					summary: v.summary || "",
					content: v.content || "",
					keywords: Array.isArray(v.keywords) ? v.keywords : [],
				};
			}
		}
		return out;
	}
	return {};
}

function normalizeKnowledgeInput(raw = {}) {
	const source = raw && typeof raw === "object" ? { ...raw } : {};
	const normalized = {
		...(source.slug !== undefined && String(source.slug).trim()
			? { slug: sanitizeSupportSlug(source.slug) }
			: {}),
		type: source.type || "faq",
		category: source.category || "general",
		title: typeof source.title === "string" ? source.title.trim() : "",
		summary: typeof source.summary === "string" ? source.summary.trim() : "",
		content: typeof source.content === "string" ? source.content.trim() : "",
		keywords: normalizeKeywordArray(source.keywords),
		isOfficialPolicy:
			source.isOfficialPolicy === true ||
			source.isOfficialPolicy === "true" ||
			source.isOfficialPolicy === "on" ||
			source.isOfficialPolicy === "1",
		policySourceUrl:
			typeof source.policySourceUrl === "string" ? source.policySourceUrl.trim() : "",
		isPublished:
			source.isPublished === undefined
				? true
				: source.isPublished === true ||
					source.isPublished === "true" ||
					source.isPublished === "on" ||
					source.isPublished === "1",
		displayOrder:
			source.displayOrder !== undefined && source.displayOrder !== ""
				? Number(source.displayOrder)
				: 0,
	};

	const translations = {};
	if (source.translations && typeof source.translations === "object") {
		for (const [lang, entry] of Object.entries(source.translations)) {
			if (!SUPPORT_LANGUAGES.includes(lang) || !entry || typeof entry !== "object") continue;
			const tTitle = typeof entry.title === "string" ? entry.title.trim() : "";
			const tSummary = typeof entry.summary === "string" ? entry.summary.trim() : "";
			const tContent = typeof entry.content === "string" ? entry.content.trim() : "";
			const tKeywords = normalizeKeywordArray(entry.keywords);
			if (tTitle || tSummary || tContent || tKeywords.length > 0) {
				translations[lang] = {
					title: tTitle,
					summary: tSummary,
					content: tContent,
					keywords: tKeywords,
				};
			}
		}
	}

	// Convenience support for flat Hindi fields from HTML admin forms
	if (
		source.hiTitle !== undefined ||
		source.hiSummary !== undefined ||
		source.hiContent !== undefined ||
		source.hiKeywords !== undefined
	) {
		const hiTitle = typeof source.hiTitle === "string" ? source.hiTitle.trim() : "";
		const hiSummary = typeof source.hiSummary === "string" ? source.hiSummary.trim() : "";
		const hiContent = typeof source.hiContent === "string" ? source.hiContent.trim() : "";
		const hiKeywords = normalizeKeywordArray(source.hiKeywords);
		if (hiTitle || hiSummary || hiContent || hiKeywords.length > 0) {
			translations.hi = {
				title: hiTitle,
				summary: hiSummary,
				content: hiContent,
				keywords: hiKeywords,
			};
		}
	}

	normalized.translations = translations;
	return normalized;
}

class SupportKnowledgeService {
	static invalidateCache() {
		kbCacheVersion += 1;
		searchCache.clear();
	}

	static resetStateForTests() {
		seededChecked = false;
		this.invalidateCache();
	}

	/**
	 * Seed verified public Manzenia FAQs, articles, and policies when collection is empty.
	 * Never overwrites administrator-edited or unpublished records.
	 */
	static async ensureDefaultKnowledgeSeeded() {
		if (seededChecked) {
			return { seeded: 0 };
		}
		const count = await SupportKnowledgeItem.estimatedDocumentCount();
		if (count > 0) {
			seededChecked = true;
			return { seeded: 0 };
		}

		const defaults = buildDefaultSupportKnowledgeSeed();
		let inserted = 0;
		for (const item of defaults) {
			try {
				await SupportKnowledgeItem.create(item);
				inserted += 1;
			} catch (err) {
				if (!err || err.code !== 11000) {
					throw err;
				}
			}
		}
		seededChecked = true;
		if (inserted > 0) {
			this.invalidateCache();
		}
		return { seeded: inserted };
	}

	/**
	 * Admin utility: insert only default knowledge slugs not currently in MongoDB.
	 */
	static async restoreMissingDefaults(adminUser, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required");
		}
		const defaults = buildDefaultSupportKnowledgeSeed();
		const existingSlugs = new Set(
			(await SupportKnowledgeItem.find().select("slug -_id").lean()).map((d) => d.slug),
		);
		let inserted = 0;
		for (const item of defaults) {
			if (!existingSlugs.has(item.slug)) {
				await SupportKnowledgeItem.create({
					...item,
					createdBy: adminUser._id,
					updatedBy: adminUser._id,
				});
				inserted += 1;
			}
		}
		seededChecked = true;
		if (inserted > 0) {
			this.invalidateCache();
			await SupportFoundationService.recordAuditLog({
				actorUser: adminUser._id,
				actorRole: "admin",
				action: "knowledge.defaults_restored",
				targetType: "knowledge",
				targetId: "seed",
				metadata: { inserted },
				ipAddress,
			});
		}
		return { inserted };
	}

	/**
	 * Project a SupportKnowledgeItem into the requested language with safe English fallback.
	 */
	static localizeKnowledgeItem(doc, language = "en") {
		if (!doc) return null;
		const reqLang = SUPPORT_LANGUAGES.includes(String(language || "").toLowerCase())
			? String(language).toLowerCase()
			: "en";
		const plainTranslations = serializeTranslationsMap(doc.translations);
		const localized = reqLang !== "en" ? plainTranslations[reqLang] : null;
		const hasTranslation = Boolean(localized && (localized.title || localized.content));

		return {
			_id: String(doc._id),
			slug: doc.slug,
			type: doc.type,
			category: doc.category,
			title: (hasTranslation && localized.title) || doc.title,
			summary: (hasTranslation && localized.summary) || doc.summary || "",
			content: (hasTranslation && localized.content) || doc.content,
			keywords:
				hasTranslation && Array.isArray(localized.keywords) && localized.keywords.length > 0
					? localized.keywords
					: Array.isArray(doc.keywords)
						? doc.keywords
						: [],
			canonicalTitle: doc.title,
			canonicalSummary: doc.summary || "",
			canonicalContent: doc.content,
			translations: plainTranslations,
			requestedLanguage: reqLang,
			resolvedLanguage: hasTranslation ? reqLang : "en",
			translationAvailable: reqLang === "en" ? true : hasTranslation,
			isOfficialPolicy: Boolean(doc.isOfficialPolicy),
			policySourceUrl: doc.policySourceUrl || "",
			isPublished: Boolean(doc.isPublished),
			displayOrder: Number(doc.displayOrder || 0),
			helpfulCount: Number(doc.helpfulCount || 0),
			updatedAt: doc.updatedAt || null,
		};
	}

	/**
	 * Search and retrieve verified knowledge items using MongoDB text & localized regex matching.
	 * Uses a short-TTL cache for published queries, automatically invalidated on admin updates.
	 */
	static async searchKnowledge({
		query = "",
		type = "",
		category = "",
		language = "en",
		publishedOnly = true,
		limit = 8,
		page = 1,
	} = {}) {
		await this.ensureDefaultKnowledgeSeeded();

		const cleanQuery = typeof query === "string" ? query.trim().slice(0, 200) : "";
		const cleanType = SUPPORT_KB_TYPES.includes(type) ? type : "";
		const cleanCategory = SUPPORT_KB_CATEGORIES.includes(category) ? category : "";
		const cleanLang = SUPPORT_LANGUAGES.includes(String(language || "").toLowerCase())
			? String(language).toLowerCase()
			: "en";
		const parsedLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 8));
		const parsedPage = Math.max(1, parseInt(page, 10) || 1);

		const cacheKey = JSON.stringify([
			kbCacheVersion,
			cleanQuery.toLowerCase(),
			cleanType,
			cleanCategory,
			cleanLang,
			Boolean(publishedOnly),
			parsedLimit,
			parsedPage,
		]);
		const cached = publishedOnly ? searchCache.get(cacheKey) : null;
		if (cached && cached.expiresAt > Date.now()) {
			return cached.value;
		}

		const baseFilter = {};
		if (publishedOnly) baseFilter.isPublished = true;
		if (cleanType) baseFilter.type = cleanType;
		if (cleanCategory) baseFilter.category = cleanCategory;

		let scoredDocs = [];
		if (cleanQuery) {
			// Combine MongoDB $text results with token regex across canonical + translated fields
			const tokens = Array.from(
				new Set(
					cleanQuery
						.split(/[\s,?.!।/\\-]+/)
						.map((t) => t.trim())
						.filter((t) => t.length >= 2),
				),
			).slice(0, 8);

			let textMatches = [];
			try {
				textMatches = await SupportKnowledgeItem.find(
					{ ...baseFilter, $text: { $search: cleanQuery } },
					{ score: { $meta: "textScore" } },
				)
					.sort({ score: { $meta: "textScore" } })
					.limit(25)
					.lean();
			} catch {
				textMatches = [];
			}

			let regexMatches = [];
			if (tokens.length > 0) {
				const tokenOrClauses = [];
				for (const tok of tokens) {
					const rx = new RegExp(escapeRegex(tok), "i");
					tokenOrClauses.push(
						{ title: rx },
						{ summary: rx },
						{ keywords: rx },
						{ content: rx },
						{ [`translations.${cleanLang}.title`]: rx },
						{ [`translations.${cleanLang}.summary`]: rx },
						{ [`translations.${cleanLang}.keywords`]: rx },
						{ [`translations.${cleanLang}.content`]: rx },
					);
				}
				regexMatches = await SupportKnowledgeItem.find({
					...baseFilter,
					$or: tokenOrClauses,
				})
					.limit(30)
					.lean();
			}

			const mergedMap = new Map();
			for (const doc of textMatches) {
				mergedMap.set(String(doc._id), { doc, score: (doc.score || 1) * 5 });
			}
			for (const doc of regexMatches) {
				const id = String(doc._id);
				const prev = mergedMap.get(id) || { doc, score: 0 };
				const localized = this.localizeKnowledgeItem(doc, cleanLang);
				const titleLower = (localized.title || "").toLowerCase();
				const summaryLower = (localized.summary || "").toLowerCase();
				const contentLower = (localized.content || "").toLowerCase();
				const kwLower = (localized.keywords || []).map((k) => k.toLowerCase());

				let lexicalBonus = 0;
				for (const tok of tokens) {
					const tl = tok.toLowerCase();
					if (titleLower.includes(tl)) lexicalBonus += 6;
					if (kwLower.some((k) => k.includes(tl))) lexicalBonus += 5;
					if (summaryLower.includes(tl)) lexicalBonus += 3;
					if (contentLower.includes(tl)) lexicalBonus += 2;
				}
				if (doc.isOfficialPolicy) lexicalBonus += 1;
				mergedMap.set(id, { doc, score: prev.score + lexicalBonus });
			}

			scoredDocs = Array.from(mergedMap.values())
				.sort((a, b) => {
					if (b.score !== a.score) return b.score - a.score;
					return (a.doc.displayOrder || 0) - (b.doc.displayOrder || 0);
				})
				.map((entry) => ({
					...this.localizeKnowledgeItem(entry.doc, cleanLang),
					relevanceScore: Number(entry.score.toFixed(2)),
				}));
		} else {
			const allMatching = await SupportKnowledgeItem.find(baseFilter)
				.sort({ displayOrder: 1, updatedAt: -1 })
				.lean();
			scoredDocs = allMatching.map((doc) => ({
				...this.localizeKnowledgeItem(doc, cleanLang),
				relevanceScore: 1,
			}));
		}

		const total = scoredDocs.length;
		const totalPages = Math.ceil(total / parsedLimit) || 1;
		const safePage = Math.min(parsedPage, totalPages);
		const skip = (safePage - 1) * parsedLimit;
		const items = scoredDocs.slice(skip, skip + parsedLimit);

		const result = {
			items,
			total,
			page: safePage,
			totalPages,
			limit: parsedLimit,
			language: cleanLang,
			kbVersion: kbCacheVersion,
		};

		if (publishedOnly) {
			if (searchCache.size >= KB_SEARCH_CACHE_MAX_ENTRIES) {
				const oldestKey = searchCache.keys().next().value;
				if (oldestKey !== undefined) searchCache.delete(oldestKey);
			}
			searchCache.set(cacheKey, {
				value: result,
				expiresAt: Date.now() + KB_SEARCH_CACHE_TTL_MS,
			});
		}

		return result;
	}

	/**
	 * Return category counts for published knowledge base items.
	 */
	static async getPublishedCategoriesSummary() {
		await this.ensureDefaultKnowledgeSeeded();
		const counts = await SupportKnowledgeItem.aggregate([
			{ $match: { isPublished: true } },
			{ $group: { _id: "$category", count: { $sum: 1 } } },
			{ $sort: { _id: 1 } },
		]);
		return counts.map((c) => ({ category: c._id, count: c.count }));
	}

	/**
	 * Fetch a single knowledge item by MongoDB ObjectId or slug.
	 */
	static async getKnowledgeItem(idOrSlug, { includeUnpublished = false, language = "en" } = {}) {
		await this.ensureDefaultKnowledgeSeeded();
		const key = String(idOrSlug || "").trim();
		if (!key) {
			throw AppError.notFound("Knowledge item identifier is required");
		}
		const filter = mongoose.Types.ObjectId.isValid(key)
			? { _id: key }
			: { slug: key.toLowerCase() };
		if (!includeUnpublished) {
			filter.isPublished = true;
		}
		const doc = await SupportKnowledgeItem.findOne(filter).lean();
		if (!doc) {
			throw AppError.notFound("Knowledge base item not found");
		}
		return this.localizeKnowledgeItem(doc, language);
	}

	/**
	 * Admin: list knowledge items with search, type/category/publish filters, and metrics.
	 */
	static async listKnowledgeAdmin({
		search = "",
		type = "",
		category = "",
		status = "",
		language = "en",
		page = 1,
		limit = 20,
	} = {}) {
		await this.ensureDefaultKnowledgeSeeded();

		const parsedPage = Math.max(1, parseInt(page, 10) || 1);
		const parsedLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
		const skip = (parsedPage - 1) * parsedLimit;

		const filter = {};
		if (SUPPORT_KB_TYPES.includes(type)) filter.type = type;
		if (SUPPORT_KB_CATEGORIES.includes(category)) filter.category = category;
		if (status === "published") filter.isPublished = true;
		else if (status === "draft") filter.isPublished = false;

		if (typeof search === "string" && search.trim()) {
			const rx = new RegExp(escapeRegex(search.trim()), "i");
			filter.$or = [
				{ title: rx },
				{ summary: rx },
				{ content: rx },
				{ slug: rx },
				{ keywords: rx },
				{ "translations.hi.title": rx },
				{ "translations.hi.content": rx },
			];
		}

		const [docs, total, totalAll, publishedCount, policyCount, hiCount] = await Promise.all([
			SupportKnowledgeItem.find(filter)
				.sort({ displayOrder: 1, updatedAt: -1 })
				.skip(skip)
				.limit(parsedLimit)
				.lean(),
			SupportKnowledgeItem.countDocuments(filter),
			SupportKnowledgeItem.countDocuments(),
			SupportKnowledgeItem.countDocuments({ isPublished: true }),
			SupportKnowledgeItem.countDocuments({ isOfficialPolicy: true }),
			SupportKnowledgeItem.countDocuments({ "translations.hi.content": { $exists: true, $ne: "" } }),
		]);

		return {
			items: docs.map((d) => this.localizeKnowledgeItem(d, language)),
			total,
			page: parsedPage,
			totalPages: Math.ceil(total / parsedLimit) || 1,
			stats: {
				total: totalAll,
				published: publishedCount,
				drafts: Math.max(0, totalAll - publishedCount),
				policies: policyCount,
				hindiTranslated: hiCount,
			},
		};
	}

	static async _generateUniqueSlug(baseTitle, providedSlug = "", excludeId = null) {
		const base = sanitizeSupportSlug(providedSlug || baseTitle) || `kb-${Date.now()}`;
		for (let i = 0; i < 10; i++) {
			const candidate = i === 0 ? base : `${base}-${i + 1}`;
			const existing = await SupportKnowledgeItem.findOne({
				slug: candidate,
				...(excludeId ? { _id: { $ne: excludeId } } : {}),
			})
				.select("_id")
				.lean();
			if (!existing) {
				return candidate;
			}
		}
		return `${base}-${Date.now()}`;
	}

	/**
	 * Admin: create a new FAQ, support article, or policy with optional translations.
	 */
	static async createKnowledgeItem(rawPayload = {}, adminUser, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to manage knowledge base");
		}
		await this.ensureDefaultKnowledgeSeeded();

		const prepared = normalizeKnowledgeInput(rawPayload);
		const { error, value } = supportKnowledgeItemSchema.validate(prepared, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const slug = await this._generateUniqueSlug(value.title, value.slug);
		const created = await SupportKnowledgeItem.create({
			...value,
			slug,
			createdBy: adminUser._id,
			updatedBy: adminUser._id,
		});

		this.invalidateCache();

		await SupportFoundationService.recordAuditLog({
			actorUser: adminUser._id,
			actorRole: "admin",
			action: "knowledge.created",
			targetType: "knowledge",
			targetId: created.slug,
			metadata: {
				type: created.type,
				category: created.category,
				isPublished: created.isPublished,
				isOfficialPolicy: created.isOfficialPolicy,
			},
			ipAddress,
		});

		return this.localizeKnowledgeItem(created.toObject(), "en");
	}

	/**
	 * Admin: update an existing FAQ, article, policy, or its translations.
	 */
	static async updateKnowledgeItem(id, rawPayload = {}, adminUser, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to manage knowledge base");
		}
		if (!mongoose.Types.ObjectId.isValid(id)) {
			throw AppError.notFound("Invalid knowledge item ID");
		}
		const existing = await SupportKnowledgeItem.findById(id);
		if (!existing) {
			throw AppError.notFound("Knowledge base item not found");
		}

		const raw = rawPayload && typeof rawPayload === "object" ? rawPayload : {};
		const hasFlatHindi =
			raw.hiTitle !== undefined ||
			raw.hiSummary !== undefined ||
			raw.hiContent !== undefined ||
			raw.hiKeywords !== undefined;
		const existingTranslations = serializeTranslationsMap(existing.translations);
		const { hi: _discardHi, ...otherTranslations } = existingTranslations;
		const mergedInput = {
			slug: raw.slug !== undefined ? raw.slug : existing.slug,
			type: raw.type !== undefined ? raw.type : existing.type,
			category: raw.category !== undefined ? raw.category : existing.category,
			title: raw.title !== undefined ? raw.title : existing.title,
			summary: raw.summary !== undefined ? raw.summary : existing.summary,
			content: raw.content !== undefined ? raw.content : existing.content,
			keywords: raw.keywords !== undefined ? raw.keywords : existing.keywords,
			isOfficialPolicy:
				raw.isOfficialPolicy !== undefined ? raw.isOfficialPolicy : existing.isOfficialPolicy,
			policySourceUrl:
				raw.policySourceUrl !== undefined ? raw.policySourceUrl : existing.policySourceUrl,
			isPublished: raw.isPublished !== undefined ? raw.isPublished : existing.isPublished,
			displayOrder: raw.displayOrder !== undefined ? raw.displayOrder : existing.displayOrder,
			...(raw.translations !== undefined
				? { translations: raw.translations }
				: hasFlatHindi
					? { translations: otherTranslations }
					: { translations: existingTranslations }),
			...(hasFlatHindi
				? {
						hiTitle: raw.hiTitle !== undefined ? raw.hiTitle : existingTranslations.hi?.title || "",
						hiSummary:
							raw.hiSummary !== undefined ? raw.hiSummary : existingTranslations.hi?.summary || "",
						hiContent:
							raw.hiContent !== undefined ? raw.hiContent : existingTranslations.hi?.content || "",
						hiKeywords:
							raw.hiKeywords !== undefined ? raw.hiKeywords : existingTranslations.hi?.keywords || [],
					}
				: {}),
		};

		const prepared = normalizeKnowledgeInput(mergedInput);
		const { error, value } = supportKnowledgeItemSchema.validate(prepared, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const nextSlug = await this._generateUniqueSlug(
			value.title,
			value.slug || existing.slug,
			existing._id,
		);

		existing.slug = nextSlug;
		existing.type = value.type;
		existing.category = value.category;
		existing.title = value.title;
		existing.summary = value.summary;
		existing.content = value.content;
		existing.keywords = value.keywords;
		existing.translations = value.translations;
		existing.isOfficialPolicy = value.isOfficialPolicy;
		existing.policySourceUrl = value.policySourceUrl;
		existing.isPublished = value.isPublished;
		existing.displayOrder = value.displayOrder;
		existing.updatedBy = adminUser._id;

		await existing.save();
		this.invalidateCache();

		await SupportFoundationService.recordAuditLog({
			actorUser: adminUser._id,
			actorRole: "admin",
			action: "knowledge.updated",
			targetType: "knowledge",
			targetId: existing.slug,
			metadata: {
				type: existing.type,
				category: existing.category,
				isPublished: existing.isPublished,
			},
			ipAddress,
		});

		return this.localizeKnowledgeItem(existing.toObject(), "en");
	}

	/**
	 * Admin: toggle published vs unpublished state of a knowledge base item.
	 */
	static async toggleKnowledgePublish(id, adminUser, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to manage knowledge base");
		}
		if (!mongoose.Types.ObjectId.isValid(id)) {
			throw AppError.notFound("Invalid knowledge item ID");
		}
		const item = await SupportKnowledgeItem.findById(id);
		if (!item) {
			throw AppError.notFound("Knowledge base item not found");
		}

		item.isPublished = !item.isPublished;
		item.updatedBy = adminUser._id;
		await item.save();
		this.invalidateCache();

		await SupportFoundationService.recordAuditLog({
			actorUser: adminUser._id,
			actorRole: "admin",
			action: item.isPublished ? "knowledge.published" : "knowledge.unpublished",
			targetType: "knowledge",
			targetId: item.slug,
			metadata: { isPublished: item.isPublished },
			ipAddress,
		});

		return this.localizeKnowledgeItem(item.toObject(), "en");
	}

	/**
	 * Admin: permanently remove a knowledge base item.
	 */
	static async deleteKnowledgeItem(id, adminUser, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to manage knowledge base");
		}
		if (!mongoose.Types.ObjectId.isValid(id)) {
			throw AppError.notFound("Invalid knowledge item ID");
		}
		const deleted = await SupportKnowledgeItem.findByIdAndDelete(id);
		if (!deleted) {
			throw AppError.notFound("Knowledge base item not found");
		}
		this.invalidateCache();

		await SupportFoundationService.recordAuditLog({
			actorUser: adminUser._id,
			actorRole: "admin",
			action: "knowledge.deleted",
			targetType: "knowledge",
			targetId: deleted.slug,
			metadata: { title: deleted.title, type: deleted.type },
			ipAddress,
		});

		return { deleted: true, id: String(deleted._id), slug: deleted.slug, title: deleted.title };
	}
}

module.exports = SupportKnowledgeService;
