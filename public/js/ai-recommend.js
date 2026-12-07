/**
 * Manzenia Phase 4: Structured AI Recommendation Form Controller
 * Progressive enhancement over GET /recommendations & POST /api/v1/ai/recommendations.
 * Strictly CSP-compliant (zero inline handlers) and XSS-safe.
 */
(function () {
	"use strict";

	const PURPOSE_LABELS = {
		family: "Family Vacation",
		romantic: "Romantic Getaway",
		business: "Business Travel",
		workation: "Remote Work / Workation",
		adventure: "Adventure & Nature",
		luxury: "Luxury Escape",
		budget: "Budget-Friendly Stay",
		solo: "Solo Explorer",
		group: "Group Retreat",
		leisure: "Relaxed Leisure",
	};

	const PLACEHOLDER_IMG = "/images/listing-placeholder.jpg";

	function escapeHtml(value) {
		return String(value ?? "")
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;")
			.replace(/'/g, "&#39;");
	}

	function safeImgUrl(url) {
		if (typeof url !== "string") return PLACEHOLDER_IMG;
		const trimmed = url.trim();
		if (!trimmed) return PLACEHOLDER_IMG;
		if (/^https?:\/\//i.test(trimmed)) return trimmed;
		if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
		return PLACEHOLDER_IMG;
	}

	function safeListingId(id) {
		return String(id || "").replace(/[^a-fA-F0-9_-]/g, "");
	}

	function readCsrfToken() {
		if (typeof window.getCsrfToken === "function") {
			return window.getCsrfToken();
		}
		const meta = document.querySelector('meta[name="csrf-token"]');
		return meta ? meta.getAttribute("content") || "" : "";
	}

	document.addEventListener("DOMContentLoaded", () => {
		const form = document.getElementById("aiRecommendForm");
		if (!form) return;

		const destinationEl = document.getElementById("aiDestination");
		const checkInEl = document.getElementById("aiCheckIn");
		const checkOutEl = document.getElementById("aiCheckOut");
		const guestsEl = document.getElementById("aiGuests");
		const bedroomsEl = document.getElementById("aiBedrooms");
		const minBudgetEl = document.getElementById("aiMinBudget");
		const maxBudgetEl = document.getElementById("aiMaxBudget");
		const propertyTypeEl = document.getElementById("aiPropertyType");
		const travelPurposeEl = document.getElementById("aiTravelPurpose");
		const strictAmenitiesEl = document.getElementById("aiStrictAmenities");
		const additionalPreferencesEl = document.getElementById("aiAdditionalPreferences");
		const pageInputEl = document.getElementById("aiPageInput");
		const charCounterEl = document.getElementById("aiCharCounter");

		const validationAlertEl = document.getElementById("aiFormValidationAlert");
		const validationAlertTextEl = document.getElementById("aiFormValidationAlertText");
		const submitBtn = document.getElementById("aiSubmitBtn");
		const submitSpinner = document.getElementById("aiSubmitSpinner");
		const submitIcon = document.getElementById("aiSubmitIcon");
		const submitLabel = document.getElementById("aiSubmitLabel");
		const resetBtn = document.getElementById("aiResetBtn");

		const resultsColumn = document.getElementById("aiResultsColumn");
		const resultsHeading = document.getElementById("aiResultsHeading");
		const resultsSubheading = document.getElementById("aiResultsSubheading");
		const engineBadge = document.getElementById("aiEngineBadge");
		const activeCriteriaBar = document.getElementById("aiActiveCriteriaBar");
		const loadingState = document.getElementById("aiLoadingState");
		const welcomeState = document.getElementById("aiWelcomeState");
		const emptyState = document.getElementById("aiEmptyState");
		const emptyTitle = document.getElementById("aiEmptyTitle");
		const emptyMessage = document.getElementById("aiEmptyMessage");
		const emptySuggestions = document.getElementById("aiEmptySuggestions");
		const apiErrorState = document.getElementById("aiApiErrorState");
		const apiErrorText = document.getElementById("aiApiErrorText");
		const resultsGrid = document.getElementById("aiResultsGrid");
		const paginationNav = document.getElementById("aiPaginationNav");
		const paginationList = document.getElementById("aiPaginationList");
		const taxToggle = document.getElementById("aiTaxToggle");

		const exploreTopBtn = document.getElementById("aiExploreTopBtn");
		const broadenBtn = document.getElementById("aiBroadenBtn");
		const retryBtn = document.getElementById("aiRetryBtn");

		let lastPayload = null;
		let activeAbortController = null;

		const fieldFeedbackMap = {
			destination: { input: destinationEl, feedback: document.getElementById("aiDestinationFeedback") },
			checkIn: { input: checkInEl, feedback: document.getElementById("aiCheckInFeedback") },
			checkOut: { input: checkOutEl, feedback: document.getElementById("aiCheckOutFeedback") },
			guests: { input: guestsEl, feedback: document.getElementById("aiGuestsFeedback") },
			bedrooms: { input: bedroomsEl, feedback: document.getElementById("aiBedroomsFeedback") },
			minBudget: { input: minBudgetEl, feedback: document.getElementById("aiMinBudgetFeedback") },
			maxBudget: { input: maxBudgetEl, feedback: document.getElementById("aiMaxBudgetFeedback") },
			additionalPreferences: {
				input: additionalPreferencesEl,
				feedback: document.getElementById("aiAdditionalPreferencesFeedback"),
			},
		};

		function updateCharCounter() {
			if (!charCounterEl || !additionalPreferencesEl) return;
			const len = additionalPreferencesEl.value.length;
			charCounterEl.textContent = `${len} / 800`;
		}

		function clearValidationErrors() {
			if (validationAlertEl) {
				validationAlertEl.classList.add("d-none");
			}
			if (validationAlertTextEl) {
				validationAlertTextEl.textContent = "";
			}
			Object.values(fieldFeedbackMap).forEach(({ input, feedback }) => {
				if (input) input.classList.remove("is-invalid");
				if (feedback) feedback.textContent = "";
			});
		}

		function setFieldError(field, message) {
			const entry = fieldFeedbackMap[field];
			if (entry && entry.input) {
				entry.input.classList.add("is-invalid");
				if (entry.feedback) {
					entry.feedback.textContent = message;
				}
			}
		}

		function showValidationSummary(errors) {
			if (!errors || errors.length === 0) return;
			errors.forEach((err) => {
				if (err.field) setFieldError(err.field, err.message);
			});
			if (validationAlertEl && validationAlertTextEl) {
				validationAlertTextEl.textContent = errors.map((e) => e.message).join(". ");
				validationAlertEl.classList.remove("d-none");
			}
		}

		function validateFormInputs() {
			clearValidationErrors();
			const errors = [];

			const destination = destinationEl ? destinationEl.value.trim() : "";
			const checkIn = checkInEl ? checkInEl.value.trim() : "";
			const checkOut = checkOutEl ? checkOutEl.value.trim() : "";
			const guestsRaw = guestsEl ? guestsEl.value.trim() : "";
			const bedroomsRaw = bedroomsEl ? bedroomsEl.value.trim() : "";
			const minBudgetRaw = minBudgetEl ? minBudgetEl.value.trim() : "";
			const maxBudgetRaw = maxBudgetEl ? maxBudgetEl.value.trim() : "";
			const additionalPreferences = additionalPreferencesEl
				? additionalPreferencesEl.value.trim()
				: "";

			if (destination.length > 120) {
				errors.push({ field: "destination", message: "Destination cannot exceed 120 characters" });
			}

			if ((checkIn && !checkOut) || (!checkIn && checkOut)) {
				const msg = "Please select both check-in and check-out dates, or leave both empty";
				errors.push({ field: checkIn ? "checkOut" : "checkIn", message: msg });
			} else if (checkIn && checkOut) {
				const todayStr = new Date().toISOString().slice(0, 10);
				if (checkIn < todayStr) {
					errors.push({ field: "checkIn", message: "Check-in date cannot be in the past" });
				}
				if (checkOut <= checkIn) {
					errors.push({ field: "checkOut", message: "Check-out date must be after check-in date" });
				}
			}

			if (guestsRaw !== "") {
				const g = Number(guestsRaw);
				if (!Number.isInteger(g) || g < 1 || g > 50) {
					errors.push({ field: "guests", message: "Guests must be a whole number between 1 and 50" });
				}
			}

			if (bedroomsRaw !== "") {
				const b = Number(bedroomsRaw);
				if (!Number.isInteger(b) || b < 1 || b > 20) {
					errors.push({ field: "bedrooms", message: "Rooms must be a whole number between 1 and 20" });
				}
			}

			const minB = minBudgetRaw !== "" ? Number(minBudgetRaw) : null;
			const maxB = maxBudgetRaw !== "" ? Number(maxBudgetRaw) : null;

			if (minB !== null && (!Number.isFinite(minB) || minB < 0 || minB > 10000000)) {
				errors.push({ field: "minBudget", message: "Minimum budget must be between ₹0 and ₹1,00,00,000" });
			}
			if (maxB !== null && (!Number.isFinite(maxB) || maxB < 0 || maxB > 10000000)) {
				errors.push({ field: "maxBudget", message: "Maximum budget must be between ₹0 and ₹1,00,00,000" });
			}
			if (minB !== null && maxB !== null && Number.isFinite(minB) && Number.isFinite(maxB) && maxB < minB) {
				errors.push({
					field: "maxBudget",
					message: "Maximum budget must be greater than or equal to minimum budget",
				});
			}

			if (additionalPreferences.length > 800) {
				errors.push({
					field: "additionalPreferences",
					message: "Additional preferences cannot exceed 800 characters",
				});
			}

			if (errors.length > 0) {
				showValidationSummary(errors);
				return false;
			}
			return true;
		}

		function collectPayload(pageOverride) {
			const preferredAmenities = Array.from(
				form.querySelectorAll('input[name="preferredAmenities"]:checked'),
			).map((el) => el.value);

			const pageNum = pageOverride
				? Number(pageOverride)
				: Math.max(1, parseInt(pageInputEl ? pageInputEl.value : "1", 10) || 1);

			return {
				destination: destinationEl ? destinationEl.value.trim() : "",
				checkIn: checkInEl ? checkInEl.value.trim() : "",
				checkOut: checkOutEl ? checkOutEl.value.trim() : "",
				guests: guestsEl && guestsEl.value.trim() !== "" ? Number(guestsEl.value) : null,
				bedrooms: bedroomsEl && bedroomsEl.value.trim() !== "" ? Number(bedroomsEl.value) : null,
				minBudget: minBudgetEl && minBudgetEl.value.trim() !== "" ? Number(minBudgetEl.value) : null,
				maxBudget: maxBudgetEl && maxBudgetEl.value.trim() !== "" ? Number(maxBudgetEl.value) : null,
				propertyType: propertyTypeEl ? propertyTypeEl.value : "",
				preferredAmenities,
				strictAmenities: strictAmenitiesEl ? Boolean(strictAmenitiesEl.checked) : false,
				travelPurpose: travelPurposeEl ? travelPurposeEl.value : "",
				additionalPreferences: additionalPreferencesEl ? additionalPreferencesEl.value.trim() : "",
				page: pageNum,
				limit: 9,
			};
		}

		function syncBrowserQueryUrl(payload) {
			if (!window.history || typeof window.history.replaceState !== "function") return;
			const params = new URLSearchParams();
			if (payload.destination) params.set("destination", payload.destination);
			if (payload.checkIn) params.set("checkIn", payload.checkIn);
			if (payload.checkOut) params.set("checkOut", payload.checkOut);
			if (payload.guests !== null) params.set("guests", String(payload.guests));
			if (payload.bedrooms !== null) params.set("bedrooms", String(payload.bedrooms));
			if (payload.minBudget !== null) params.set("minBudget", String(payload.minBudget));
			if (payload.maxBudget !== null) params.set("maxBudget", String(payload.maxBudget));
			if (payload.propertyType) params.set("propertyType", payload.propertyType);
			if (Array.isArray(payload.preferredAmenities)) {
				payload.preferredAmenities.forEach((am) => params.append("preferredAmenities", am));
			}
			if (payload.strictAmenities) params.set("strictAmenities", "true");
			if (payload.travelPurpose) params.set("travelPurpose", payload.travelPurpose);
			if (payload.additionalPreferences) params.set("additionalPreferences", payload.additionalPreferences);
			if (payload.page > 1) params.set("page", String(payload.page));

			const qs = params.toString();
			const nextUrl = qs ? `/recommendations?${qs}` : "/recommendations";
			window.history.replaceState(null, "", nextUrl);
		}

		function setLoadingState(isLoading) {
			if (submitBtn) submitBtn.disabled = isLoading;
			if (submitSpinner) submitSpinner.classList.toggle("d-none", !isLoading);
			if (submitIcon) submitIcon.classList.toggle("d-none", isLoading);
			if (submitLabel) {
				submitLabel.textContent = isLoading ? "Finding Stays..." : "Find Recommended Stays";
			}
			if (loadingState) loadingState.classList.toggle("d-none", !isLoading);
			if (isLoading) {
				if (welcomeState) welcomeState.classList.add("d-none");
				if (emptyState) emptyState.classList.add("d-none");
				if (apiErrorState) apiErrorState.classList.add("d-none");
				if (resultsGrid) resultsGrid.classList.add("d-none");
				if (paginationNav) paginationNav.classList.add("d-none");
			}
		}

		function applyTaxDisplay() {
			const includeTax = Boolean(taxToggle && taxToggle.checked);
			document.querySelectorAll("#aiResultsGrid .base-price-container").forEach((el) => {
				el.classList.toggle("d-none", includeTax);
			});
			document.querySelectorAll("#aiResultsGrid .tax-price-container").forEach((el) => {
				el.classList.toggle("d-none", !includeTax);
			});
		}

		function attachDynamicImageFallbacks(container) {
			if (!container) return;
			container.querySelectorAll("img[data-fallback-src]").forEach((img) => {
				img.addEventListener("error", function handleImgError() {
					const fallback = img.getAttribute("data-fallback-src") || PLACEHOLDER_IMG;
					if (img.dataset.fallbackApplied === "true") return;
					img.dataset.fallbackApplied = "true";
					img.src = fallback;
				});
			});
		}

		function renderActiveCriteriaBar(criteria) {
			if (!activeCriteriaBar) return;
			if (!criteria || typeof criteria !== "object") {
				activeCriteriaBar.classList.add("d-none");
				activeCriteriaBar.innerHTML = "";
				return;
			}

			const badges = [];
			if (criteria.destination) {
				badges.push(
					`<span class="badge rounded-pill text-bg-light border fw-normal px-3 py-1"><i class="fa-solid fa-location-dot text-danger me-1"></i>${escapeHtml(criteria.destination)}</span>`,
				);
			}
			if (criteria.checkIn && criteria.checkOut) {
				badges.push(
					`<span class="badge rounded-pill text-bg-light border fw-normal px-3 py-1"><i class="fa-regular fa-calendar text-primary me-1"></i>${escapeHtml(criteria.checkIn)} &rarr; ${escapeHtml(criteria.checkOut)}</span>`,
				);
			}
			if (criteria.guests) {
				badges.push(
					`<span class="badge rounded-pill text-bg-light border fw-normal px-3 py-1"><i class="fa-solid fa-users text-secondary me-1"></i>${escapeHtml(criteria.guests)}+ guests</span>`,
				);
			}
			if (criteria.bedrooms) {
				badges.push(
					`<span class="badge rounded-pill text-bg-light border fw-normal px-3 py-1"><i class="fa-solid fa-bed text-secondary me-1"></i>${escapeHtml(criteria.bedrooms)}+ rooms</span>`,
				);
			}
			if (
				(criteria.minBudget !== null && criteria.minBudget !== undefined) ||
				(criteria.maxBudget !== null && criteria.maxBudget !== undefined)
			) {
				const minLabel =
					criteria.minBudget !== null && criteria.minBudget !== undefined
						? `&#x20B9;${Number(criteria.minBudget).toLocaleString("en-IN")}`
						: "&#x20B9;0";
				const maxLabel =
					criteria.maxBudget !== null && criteria.maxBudget !== undefined
						? `&#x20B9;${Number(criteria.maxBudget).toLocaleString("en-IN")}`
						: "Any";
				badges.push(
					`<span class="badge rounded-pill text-bg-light border fw-normal px-3 py-1"><i class="fa-solid fa-indian-rupee-sign text-success me-1"></i>${minLabel} - ${maxLabel}</span>`,
				);
			}
			if (Array.isArray(criteria.propertyTypes) && criteria.propertyTypes.length > 0) {
				badges.push(
					`<span class="badge rounded-pill text-bg-light border fw-normal px-3 py-1"><i class="fa-solid fa-house text-primary me-1"></i>${escapeHtml(criteria.propertyTypes.join(", "))}</span>`,
				);
			}
			if (Array.isArray(criteria.requiredAmenities) && criteria.requiredAmenities.length > 0) {
				badges.push(
					`<span class="badge rounded-pill text-bg-light border fw-normal px-3 py-1"><i class="fa-solid fa-list-check text-primary me-1"></i>${escapeHtml(criteria.requiredAmenities.join(", "))}</span>`,
				);
			}
			if (criteria.travelPurpose) {
				const label = PURPOSE_LABELS[criteria.travelPurpose] || criteria.travelPurpose;
				badges.push(
					`<span class="badge rounded-pill text-bg-light border fw-normal px-3 py-1"><i class="fa-solid fa-compass text-warning me-1"></i>${escapeHtml(label)}</span>`,
				);
			}

			if (badges.length === 0) {
				activeCriteriaBar.classList.add("d-none");
				activeCriteriaBar.innerHTML = "";
			} else {
				activeCriteriaBar.innerHTML = badges.join("");
				activeCriteriaBar.classList.remove("d-none");
			}
		}

		function buildRecommendationCardHtml(rec) {
			const listing = rec.listing || {};
			const id = safeListingId(listing._id);
			const title = escapeHtml(listing.title || "Verified Manzenia Stay");
			const locationText = escapeHtml(
				[listing.location, listing.country].filter(Boolean).join(", "),
			);
			const imgSrc = escapeHtml(safeImgUrl(listing.image && listing.image.url));
			const propertyType = listing.propertyType ? escapeHtml(listing.propertyType) : "";
			const avgRating =
				listing.avgRating && Number(listing.avgRating) > 0
					? Number(listing.avgRating).toFixed(1)
					: null;
			const basePrice = Number(listing.price || 0);
			const taxPrice = Math.round(basePrice * 1.18);
			const guestsText = listing.guests
				? `${escapeHtml(listing.guests)} guest${listing.guests > 1 ? "s" : ""}`
				: "";
			const roomsText = listing.bedrooms
				? `${escapeHtml(listing.bedrooms)} room${listing.bedrooms > 1 ? "s" : ""}`
				: "";
			const capacityLine = [guestsText, roomsText].filter(Boolean).join(" &middot; ");

			const chipsHtml = Array.isArray(rec.matchedCriteria)
				? rec.matchedCriteria
						.slice(0, 3)
						.map((chip) => `<span class="badge ai-criteria-chip fw-medium">${escapeHtml(chip)}</span>`)
						.join("")
				: "";

			const explanationHtml = escapeHtml(rec.explanation || "");
			const matchScore = escapeHtml(rec.matchScore ?? 0);

			return `
				<div class="col">
					<div class="card h-100 listing-card shadow-sm position-relative property-card-enhanced ai-rec-card" data-listing-id="${id}">
						<button
							type="button"
							class="wishlist-btn"
							data-listing-id="${id}"
							aria-label="Save to wishlist"
							data-wishlist-toggle="${id}"
							title="Save to Wishlist"
						>
							<i class="fa-regular fa-heart"></i>
						</button>

						<a href="/listings/${id}" class="listing-link d-flex flex-column h-100">
							<div class="card-img-wrapper position-relative overflow-hidden">
								<img
									src="${imgSrc}"
									class="card-img-top property-thumb-img"
									alt="${title}"
									loading="lazy"
									data-fallback-src="${PLACEHOLDER_IMG}"
								/>
								<div class="position-absolute top-0 start-0 m-2 d-flex flex-column gap-1" style="z-index: 2;">
									<span class="ai-match-score-badge shadow-sm">
										<i class="fa-solid fa-bullseye me-1"></i>${matchScore}% Match
									</span>
									${propertyType ? `<span class="property-badge-glass shadow-sm">${propertyType}</span>` : ""}
								</div>
								${
									avgRating
										? `<span class="position-absolute bottom-0 end-0 m-2 property-badge-glass shadow-sm d-flex align-items-center gap-1" style="z-index: 2;">
											<i class="fa-solid fa-star text-warning" style="font-size: 0.75rem;"></i>
											<span class="fw-bold">${avgRating}</span>
										</span>`
										: ""
								}
							</div>

							<div class="card-body p-3 d-flex flex-column flex-grow-1">
								<div class="d-flex justify-content-between align-items-start mb-1 min-w-0">
									<h3 class="h6 card-title fw-bold text-truncate min-w-0 w-100 mb-0" style="color: var(--ink-900); font-size: 1.02rem;" title="${title}">
										${title}
									</h3>
								</div>
								<p class="card-text text-muted small text-truncate mb-1">
									<i class="fa-solid fa-location-dot me-1 text-danger"></i>
									${locationText}
								</p>
								${capacityLine ? `<p class="card-text text-muted mb-2" style="font-size: 0.82rem;">${capacityLine}</p>` : ""}
								${chipsHtml ? `<div class="d-flex flex-wrap gap-1 mb-2">${chipsHtml}</div>` : ""}
								<div class="ai-explanation-box rounded-3 p-2 mb-2">
									<div class="small fw-semibold text-primary mb-1" style="font-size: 0.76rem;">
										<i class="fa-solid fa-wand-magic-sparkles me-1"></i>Why this fits you
									</div>
									<p class="small text-muted mb-0 ai-explanation-text">${explanationHtml}</p>
								</div>
								<div class="mt-auto pt-2 border-top d-flex align-items-center justify-content-between gap-2" style="border-color: var(--paper-200) !important;">
									<p class="card-text price-display mb-0">
										<span class="base-price-container">
											<span class="fw-bold fs-6" style="color: var(--navy-900);">&#x20B9;${basePrice.toLocaleString("en-IN")}</span>
											<span class="text-muted fw-normal small"> / night</span>
										</span>
										<span class="tax-price-container d-none text-dark">
											<span class="fw-bold fs-6" style="color: var(--navy-900);">&#x20B9;${taxPrice.toLocaleString("en-IN")}</span>
											<span class="text-muted fw-normal small"> / night (incl. 18% GST)</span>
										</span>
									</p>
									<span class="small fw-semibold text-primary text-nowrap">
										View Stay <i class="fa-solid fa-arrow-right ms-1"></i>
									</span>
								</div>
							</div>
						</a>
					</div>
				</div>
			`;
		}

		function renderPagination(pagination) {
			if (!paginationNav || !paginationList) return;
			if (!pagination || pagination.totalPages <= 1) {
				paginationNav.classList.add("d-none");
				paginationList.innerHTML = "";
				return;
			}

			const items = [];
			items.push(`
				<li class="page-item ${!pagination.hasPrevPage ? "disabled" : ""}">
					<button type="button" class="page-link rounded-pill px-3" data-ai-page="${pagination.prevPage || 1}" ${!pagination.hasPrevPage ? "disabled" : ""}>
						<i class="fa-solid fa-chevron-left me-1"></i>Prev
					</button>
				</li>
			`);

			for (let p = 1; p <= pagination.totalPages; p++) {
				items.push(`
					<li class="page-item ${p === pagination.currentPage ? "active" : ""}">
						<button type="button" class="page-link rounded-pill" data-ai-page="${p}">${p}</button>
					</li>
				`);
			}

			items.push(`
				<li class="page-item ${!pagination.hasNextPage ? "disabled" : ""}">
					<button type="button" class="page-link rounded-pill px-3" data-ai-page="${pagination.nextPage || pagination.totalPages}" ${!pagination.hasNextPage ? "disabled" : ""}>
						Next<i class="fa-solid fa-chevron-right ms-1"></i>
					</button>
				</li>
			`);

			paginationList.innerHTML = items.join("");
			paginationNav.classList.remove("d-none");
		}

		function renderResults(data) {
			const recs = Array.isArray(data.recommendations) ? data.recommendations : [];
			const pagination = data.pagination || { totalItems: recs.length, totalPages: 1, currentPage: 1 };
			const meta = data.engineMeta || {};

			if (resultsHeading) {
				resultsHeading.textContent = `${pagination.totalItems} Recommended Stay${pagination.totalItems === 1 ? "" : "s"}`;
			}
			if (engineBadge) {
				engineBadge.className = `badge rounded-pill ${
					meta.usedGemini
						? "bg-primary-subtle text-primary border border-primary-subtle"
						: "bg-secondary-subtle text-secondary border"
				}`;
				engineBadge.textContent = meta.usedGemini
					? "Gemini AI + Verified Ranking"
					: "Rule-Based Verified Ranking";
				engineBadge.classList.remove("d-none");
			}
			if (resultsSubheading) {
				resultsSubheading.textContent = meta.fallbackUsed
					? "AI natural-language parsing used rule-based fallback • All listings verified from MongoDB."
					: "Ranked from genuine Manzenia listings with transparent match explanations.";
			}

			renderActiveCriteriaBar(data.criteria);
			if (welcomeState) welcomeState.classList.add("d-none");
			if (apiErrorState) apiErrorState.classList.add("d-none");

			if (recs.length === 0) {
				if (resultsGrid) {
					resultsGrid.innerHTML = "";
					resultsGrid.classList.add("d-none");
				}
				if (paginationNav) paginationNav.classList.add("d-none");
				if (emptyState) {
					const empty = data.emptyState || {};
					if (emptyTitle) emptyTitle.textContent = empty.title || "No matching accommodations found";
					if (emptyMessage) {
						emptyMessage.textContent =
							empty.message ||
							"No verified Manzenia properties satisfied all of your mandatory stay criteria.";
					}
					if (emptySuggestions) {
						const sugs = Array.isArray(empty.suggestions) ? empty.suggestions : [];
						emptySuggestions.innerHTML = sugs
							.map(
								(s) =>
									`<li class="mb-1"><i class="fa-regular fa-lightbulb text-warning me-2"></i>${escapeHtml(s)}</li>`,
							)
							.join("");
					}
					emptyState.classList.remove("d-none");
				}
				return;
			}

			if (emptyState) emptyState.classList.add("d-none");
			if (resultsGrid) {
				resultsGrid.innerHTML = recs.map(buildRecommendationCardHtml).join("");
				resultsGrid.classList.remove("d-none");
				attachDynamicImageFallbacks(resultsGrid);
			}

			applyTaxDisplay();
			renderPagination(pagination);

			if (typeof window.syncWishlistIcons === "function") {
				window.syncWishlistIcons();
			}
		}

		async function submitRecommendationRequest(payload, { scrollToResults = false } = {}) {
			if (activeAbortController) {
				activeAbortController.abort();
			}
			activeAbortController = new AbortController();
			lastPayload = payload;
			if (pageInputEl) pageInputEl.value = String(payload.page || 1);

			syncBrowserQueryUrl(payload);
			setLoadingState(true);

			try {
				const response = await fetch("/api/v1/ai/recommendations", {
					method: "POST",
					credentials: "same-origin",
					headers: {
						"Content-Type": "application/json",
						Accept: "application/json",
						"X-CSRF-Token": readCsrfToken(),
					},
					body: JSON.stringify(payload),
					signal: activeAbortController.signal,
				});

				const json = await response.json().catch(() => null);

				if (!response.ok) {
					if (response.status === 400 && json && Array.isArray(json.errors)) {
						showValidationSummary(json.errors);
					}
					const errMsg =
						(json && json.message) ||
						(response.status === 429
							? "Too many AI recommendation requests. Please wait a moment and try again."
							: "Something went wrong while fetching recommendations.");
					if (apiErrorText) apiErrorText.textContent = errMsg;
					if (apiErrorState) apiErrorState.classList.remove("d-none");
					return;
				}

				const data = (json && json.data) || json;
				renderResults(data);

				if (scrollToResults && window.innerWidth < 992 && resultsColumn) {
					resultsColumn.scrollIntoView({ behavior: "smooth", block: "start" });
				}
			} catch (err) {
				if (err && err.name === "AbortError") return;
				if (apiErrorText) {
					apiErrorText.textContent =
						"Network error while contacting the recommendation engine. Please try again.";
				}
				if (apiErrorState) apiErrorState.classList.remove("d-none");
			} finally {
				setLoadingState(false);
			}
		}

		function resetAllFields() {
			form.reset();
			if (destinationEl) destinationEl.value = "";
			if (checkInEl) checkInEl.value = "";
			if (checkOutEl) checkOutEl.value = "";
			if (guestsEl) guestsEl.value = "";
			if (bedroomsEl) bedroomsEl.value = "";
			if (minBudgetEl) minBudgetEl.value = "";
			if (maxBudgetEl) maxBudgetEl.value = "";
			if (propertyTypeEl) propertyTypeEl.value = "";
			if (travelPurposeEl) travelPurposeEl.value = "";
			if (strictAmenitiesEl) strictAmenitiesEl.checked = false;
			if (additionalPreferencesEl) additionalPreferencesEl.value = "";
			if (pageInputEl) pageInputEl.value = "1";
			form.querySelectorAll('input[name="preferredAmenities"]').forEach((cb) => {
				cb.checked = false;
			});
			clearValidationErrors();
			updateCharCounter();
			if (window.history && typeof window.history.replaceState === "function") {
				window.history.replaceState(null, "", "/recommendations");
			}
		}

		// Sync min checkout date to check-in date cleanly
		if (checkInEl && checkOutEl) {
			checkInEl.addEventListener("change", () => {
				if (checkInEl.value) {
					checkOutEl.min = checkInEl.value;
					if (checkOutEl.value && checkOutEl.value <= checkInEl.value) {
						checkOutEl.value = "";
					}
				}
			});
		}

		if (additionalPreferencesEl) {
			additionalPreferencesEl.addEventListener("input", updateCharCounter);
			updateCharCounter();
		}

		// Sample inspiration prompt buttons
		form.querySelectorAll(".ai-sample-prompt").forEach((btn) => {
			btn.addEventListener("click", () => {
				const promptText = btn.getAttribute("data-prompt") || "";
				if (additionalPreferencesEl) {
					additionalPreferencesEl.value = promptText;
					updateCharCounter();
					additionalPreferencesEl.focus();
				}
			});
		});

		form.addEventListener("submit", (event) => {
			event.preventDefault();
			if (!validateFormInputs()) return;
			if (pageInputEl) pageInputEl.value = "1";
			const payload = collectPayload(1);
			submitRecommendationRequest(payload, { scrollToResults: true });
		});

		if (resetBtn) {
			resetBtn.addEventListener("click", () => {
				resetAllFields();
				if (resultsGrid) {
					resultsGrid.innerHTML = "";
					resultsGrid.classList.add("d-none");
				}
				if (emptyState) emptyState.classList.add("d-none");
				if (apiErrorState) apiErrorState.classList.add("d-none");
				if (paginationNav) paginationNav.classList.add("d-none");
				if (activeCriteriaBar) activeCriteriaBar.classList.add("d-none");
				if (welcomeState) welcomeState.classList.remove("d-none");
				if (resultsHeading) resultsHeading.textContent = "Personalized Stay Recommendations";
				if (resultsSubheading) {
					resultsSubheading.textContent =
						'Enter any combination of filters above or click "Find Recommended Stays" to discover top matches.';
				}
				if (engineBadge) engineBadge.classList.add("d-none");
			});
		}

		if (exploreTopBtn) {
			exploreTopBtn.addEventListener("click", () => {
				const payload = collectPayload(1);
				submitRecommendationRequest(payload, { scrollToResults: false });
			});
		}

		if (broadenBtn) {
			broadenBtn.addEventListener("click", () => {
				resetAllFields();
				const payload = collectPayload(1);
				submitRecommendationRequest(payload, { scrollToResults: false });
			});
		}

		if (retryBtn) {
			retryBtn.addEventListener("click", () => {
				const payload = lastPayload || collectPayload(1);
				submitRecommendationRequest(payload, { scrollToResults: false });
			});
		}

		if (paginationList) {
			paginationList.addEventListener("click", (event) => {
				const btn = event.target.closest("button[data-ai-page]");
				if (!btn || btn.disabled) return;
				const nextPage = parseInt(btn.getAttribute("data-ai-page"), 10);
				if (!Number.isFinite(nextPage) || nextPage < 1) return;
				const payload = collectPayload(nextPage);
				submitRecommendationRequest(payload, { scrollToResults: true });
			});
		}

		if (taxToggle) {
			taxToggle.addEventListener("change", applyTaxDisplay);
		}

		if (resultsGrid) {
			attachDynamicImageFallbacks(resultsGrid);
		}

		// Phase 6: Clear browsing/search/preference activity history privacy button
		const clearActivityBtn = document.getElementById("aiClearActivityBtn");
		const clearActivityStatus = document.getElementById("aiClearActivityStatus");
		if (clearActivityBtn) {
			clearActivityBtn.addEventListener("click", async () => {
				clearActivityBtn.disabled = true;
				try {
					const res = await fetch("/api/v1/ai/activity", {
						method: "DELETE",
						credentials: "same-origin",
						headers: {
							Accept: "application/json",
							"X-CSRF-Token": readCsrfToken(),
						},
					});
					if (res.ok) {
						const recentSection = document.getElementById("aiRecentlyViewedSection");
						const personalizedSection = document.getElementById("aiPersonalizedSection");
						if (recentSection) recentSection.classList.add("d-none");
						if (personalizedSection) personalizedSection.classList.add("d-none");
						if (clearActivityStatus) {
							clearActivityStatus.textContent = "Your browsing & preference history was cleared.";
							clearActivityStatus.classList.remove("d-none");
						}
					}
				} catch {
					// silent fail-safe
				} finally {
					clearActivityBtn.disabled = false;
				}
			});
		}
	});
})();
