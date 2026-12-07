/**
 * Manzenia Phase 5: Conversational AI Travel Assistant Frontend Controller
 * Strict CSP-compliant event delegation (no inline handlers), XSS-safe DOM rendering,
 * CSRF token protection, conversation restart, and live property cards.
 */
(function () {
	"use strict";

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

	function buildFormUrlFromCriteria(criteria = {}) {
		const params = new URLSearchParams();
		if (criteria.destination) params.set("destination", criteria.destination);
		if (criteria.checkIn) params.set("checkIn", criteria.checkIn);
		if (criteria.checkOut) params.set("checkOut", criteria.checkOut);
		if (criteria.guests) params.set("guests", String(criteria.guests));
		if (criteria.bedrooms) params.set("bedrooms", String(criteria.bedrooms));
		if (criteria.minBudget !== null && criteria.minBudget !== undefined) {
			params.set("minBudget", String(criteria.minBudget));
		}
		if (criteria.maxBudget !== null && criteria.maxBudget !== undefined) {
			params.set("maxBudget", String(criteria.maxBudget));
		}
		if (Array.isArray(criteria.propertyTypes) && criteria.propertyTypes[0]) {
			params.set("propertyType", criteria.propertyTypes[0]);
		}
		if (Array.isArray(criteria.preferredAmenities)) {
			criteria.preferredAmenities.forEach((am) => params.append("preferredAmenities", am));
		}
		if (criteria.travelPurpose) params.set("travelPurpose", criteria.travelPurpose);
		const qs = params.toString();
		return qs ? `/recommendations?${qs}` : "/recommendations";
	}

	document.addEventListener("DOMContentLoaded", () => {
		const form = document.getElementById("aiChatForm");
		const inputEl = document.getElementById("aiChatInput");
		const sendBtn = document.getElementById("aiChatSendBtn");
		const sendSpinner = document.getElementById("aiChatSendSpinner");
		const sendIcon = document.getElementById("aiChatSendIcon");
		const resetBtn = document.getElementById("aiChatResetBtn");
		const charCounterEl = document.getElementById("aiChatCharCounter");

		const threadEl = document.getElementById("aiChatMessages");
		const typingEl = document.getElementById("aiChatTypingIndicator");
		const criteriaChipsEl = document.getElementById("aiChatCriteriaChips");
		const openFormLinkEl = document.getElementById("aiChatOpenFormLink");
		const errorBannerEl = document.getElementById("aiChatErrorBanner");
		const errorTextEl = document.getElementById("aiChatErrorText");
		const retryBtn = document.getElementById("aiChatRetryBtn");

		if (!form || !inputEl || !threadEl) return;

		let isSending = false;
		let lastAttemptPayload = null;

		function updateCharCounter() {
			if (!charCounterEl) return;
			charCounterEl.textContent = `${inputEl.value.length} / 800`;
		}

		function scrollToBottom() {
			threadEl.scrollTop = threadEl.scrollHeight;
		}

		function setBusy(busy) {
			isSending = busy;
			if (sendBtn) sendBtn.disabled = busy;
			if (resetBtn) resetBtn.disabled = busy;
			if (sendSpinner) sendSpinner.classList.toggle("d-none", !busy);
			if (sendIcon) sendIcon.classList.toggle("d-none", busy);
			if (typingEl) {
				typingEl.classList.toggle("d-none", !busy);
				if (busy) {
					threadEl.appendChild(typingEl);
					scrollToBottom();
				}
			}
		}

		function hideError() {
			if (errorBannerEl) errorBannerEl.classList.add("d-none");
		}

		function showError(msg) {
			if (errorTextEl) errorTextEl.textContent = msg;
			if (errorBannerEl) errorBannerEl.classList.remove("d-none");
		}

		function attachDynamicImageFallbacks(container) {
			if (!container) return;
			container.querySelectorAll("img[data-fallback-src]").forEach((img) => {
				img.addEventListener("error", () => {
					const fallback = img.getAttribute("data-fallback-src") || PLACEHOLDER_IMG;
					if (img.dataset.fallbackApplied === "true") return;
					img.dataset.fallbackApplied = "true";
					img.src = fallback;
				});
			});
		}

		function renderCriteriaPanel(chips = [], criteria = {}) {
			if (openFormLinkEl) {
				openFormLinkEl.setAttribute("href", buildFormUrlFromCriteria(criteria));
			}
			if (!criteriaChipsEl) return;

			if (!Array.isArray(chips) || chips.length === 0) {
				criteriaChipsEl.innerHTML =
					'<p class="small text-muted mb-0" id="aiChatEmptyCriteriaNote">No filters locked in yet. Share your destination, budget, group size, or desired amenities to start narrowing stays.</p>';
				return;
			}

			criteriaChipsEl.innerHTML = chips
				.map((chip) => {
					const removeCmd =
						typeof chip.key === "string" && chip.key.startsWith("amenity:")
							? `Remove ${chip.value}`
							: `Remove ${chip.label}`;
					return `
						<span class="badge ai-active-chip d-inline-flex align-items-center gap-1 px-2 py-2 rounded-pill">
							<span class="text-muted fw-normal">${escapeHtml(chip.label)}:</span>
							<span class="fw-semibold">${escapeHtml(chip.value)}</span>
							<button
								type="button"
								class="btn-close ai-chip-remove ms-1"
								aria-label="Remove ${escapeHtml(chip.label)}"
								data-remove-chip="${escapeHtml(removeCmd)}"
							></button>
						</span>
					`;
				})
				.join("");
		}

		function buildCardHtml(recRaw) {
			const rec = recRaw && recRaw.listing ? { ...recRaw.listing, ...recRaw } : recRaw || {};
			const id = safeListingId(rec._id);
			const title = escapeHtml(rec.title || "Manzenia Stay");
			const locationText = escapeHtml(
				[rec.location, rec.country].filter(Boolean).join(", "),
			);
			const imgSrc = escapeHtml(safeImgUrl(rec.image && rec.image.url));
			const avgRating =
				rec.avgRating && Number(rec.avgRating) > 0 ? Number(rec.avgRating).toFixed(1) : null;
			const price = Number(rec.price || 0);
			const guests = Number(rec.guests || 2);
			const propertyType = escapeHtml(rec.propertyType || "Stay");
			const explanation = escapeHtml(rec.explanation || "");
			const matchScore = escapeHtml(rec.matchScore ?? 0);

			return `
				<div class="col">
					<div class="card h-100 listing-card shadow-sm position-relative property-card-enhanced ai-chat-rec-card" data-listing-id="${id}">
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
							<div class="card-img-wrapper position-relative overflow-hidden" style="height: 155px;">
								<img
									src="${imgSrc}"
									class="card-img-top property-thumb-img h-100"
									alt="${title}"
									loading="lazy"
									data-fallback-src="${PLACEHOLDER_IMG}"
								/>
								<span class="position-absolute top-0 start-0 m-2 ai-match-score-badge shadow-sm" style="z-index: 2;">
									${matchScore}% Match
								</span>
								${
									avgRating
										? `<span class="position-absolute bottom-0 end-0 m-2 property-badge-glass shadow-sm d-flex align-items-center gap-1" style="z-index: 2;">
											<i class="fa-solid fa-star text-warning" style="font-size: 0.72rem;"></i>
											<span class="fw-bold">${avgRating}</span>
										</span>`
										: ""
								}
							</div>
							<div class="card-body p-3 d-flex flex-column flex-grow-1">
								<h3 class="h6 fw-bold text-truncate mb-1" style="color: var(--ink-900);" title="${title}">
									${title}
								</h3>
								<p class="small text-muted text-truncate mb-1">
									<i class="fa-solid fa-location-dot text-danger me-1"></i>
									${locationText}
								</p>
								<p class="small text-muted mb-2" style="font-size: 0.78rem;">
									${escapeHtml(guests)} guest${guests > 1 ? "s" : ""} &middot; ${propertyType}
								</p>
								<div class="ai-explanation-box rounded-3 p-2 mb-2">
									<p class="small text-muted mb-0 ai-explanation-text">${explanation}</p>
								</div>
								<div class="mt-auto pt-2 border-top d-flex align-items-center justify-content-between gap-2">
									<span class="fw-bold" style="color: var(--navy-900);">&#x20B9;${price.toLocaleString("en-IN")}<span class="text-muted fw-normal small">/night</span></span>
									<span class="small fw-semibold text-primary">View Details &rarr;</span>
								</div>
							</div>
						</a>
						<div class="card-footer bg-white border-top px-3 py-2 text-end">
							<button
								type="button"
								class="btn btn-sm btn-outline-secondary rounded-pill px-3 ai-alt-btn"
								data-alternatives-id="${id}"
								data-alternatives-title="${title}"
							>
								<i class="fa-solid fa-arrows-rotate me-1"></i>Find Alternatives
							</button>
						</div>
					</div>
				</div>
			`;
		}

		function appendMessageBubble(msg) {
			const turnDiv = document.createElement("div");
			turnDiv.className = `ai-chat-turn ${msg.role === "user" ? "is-user" : "is-assistant"} mb-3`;

			if (msg.role === "user") {
				turnDiv.innerHTML = `
					<div class="ai-chat-bubble ai-bubble-user">
						<p class="mb-0 ai-chat-text">${escapeHtml(msg.text)}</p>
					</div>
				`;
			} else {
				const meta = msg.engineMeta || {};
				const badgeHtml =
					meta.source && meta.source !== "welcome"
						? `<span class="badge rounded-pill ${
								meta.usedGemini
									? "bg-primary-subtle text-primary"
									: "bg-secondary-subtle text-secondary"
							}" style="font-size: 0.7rem;">${
								meta.usedGemini ? "Gemini AI" : "Rule-Based Match"
							}</span>`
						: "";

				const recs = Array.isArray(msg.recommendations) ? msg.recommendations : [];
				const cardsHtml =
					recs.length > 0
						? `<div class="row row-cols-1 row-cols-md-2 g-3 mt-2">${recs.map(buildCardHtml).join("")}</div>`
						: "";

				const followUps = Array.isArray(msg.followUpQuestions) ? msg.followUpQuestions : [];
				const followUpHtml =
					followUps.length > 0
						? `<div class="mt-2 pt-2 border-top d-flex flex-wrap gap-1 align-items-center">
								<span class="small text-muted me-1">Quick clarify:</span>
								${followUps
									.map(
										(q) =>
											`<button type="button" class="btn btn-sm btn-light border rounded-pill ai-followup-chip" data-followup="${escapeHtml(q)}">${escapeHtml(q)}</button>`,
									)
									.join("")}
							</div>`
						: "";

				turnDiv.innerHTML = `
					<div class="ai-chat-bubble ai-bubble-assistant">
						<div class="d-flex align-items-center justify-content-between gap-2 mb-1 flex-wrap">
							<span class="small fw-bold" style="color: var(--navy-900);">
								<i class="fa-solid fa-wand-magic-sparkles text-primary me-1"></i>Manzenia AI
							</span>
							${badgeHtml}
						</div>
						<p class="mb-0 ai-chat-text">${escapeHtml(msg.text)}</p>
						${cardsHtml}
						${followUpHtml}
					</div>
				`;
			}

			if (typingEl && typingEl.parentElement === threadEl) {
				threadEl.insertBefore(turnDiv, typingEl);
			} else {
				threadEl.appendChild(turnDiv);
			}

			attachDynamicImageFallbacks(turnDiv);
			if (typeof window.syncWishlistIcons === "function") {
				window.syncWishlistIcons();
			}
			scrollToBottom();
		}

		function rebuildThread(messages = []) {
			Array.from(threadEl.querySelectorAll(".ai-chat-turn:not(#aiChatTypingIndicator)")).forEach(
				(el) => el.remove(),
			);
			messages.forEach(appendMessageBubble);
		}

		async function sendChatMessage(payload, { showOptimisticUser = true } = {}) {
			if (isSending) return;
			hideError();
			lastAttemptPayload = payload;

			const displayMsg =
				payload.message ||
				(payload.referenceTitle
					? `Find alternatives to ${payload.referenceTitle}`
					: "Find alternatives to this property");

			if (showOptimisticUser) {
				appendMessageBubble({ role: "user", text: displayMsg });
			}

			setBusy(true);

			try {
				const response = await fetch("/api/v1/ai/assistant/message", {
					method: "POST",
					credentials: "same-origin",
					headers: {
						"Content-Type": "application/json",
						Accept: "application/json",
						"X-CSRF-Token": readCsrfToken(),
					},
					body: JSON.stringify({
						message: payload.message || "",
						referenceListingId: payload.referenceListingId || null,
						limit: 4,
					}),
				});

				const json = await response.json().catch(() => null);
				if (!response.ok) {
					const errMsg =
						(json && json.message) ||
						(response.status === 429
							? "You're sending messages too quickly. Please wait a moment."
							: "Could not process your request. Please try again.");
					showError(errMsg);
					return;
				}

				const data = (json && json.data) || json;
				if (Array.isArray(data.messages)) {
					rebuildThread(data.messages);
				} else if (data.message) {
					appendMessageBubble(data.message);
				}
				renderCriteriaPanel(data.criteriaChips || [], data.criteria || {});
			} catch {
				showError("Network error while reaching the Manzenia AI Travel Assistant.");
			} finally {
				setBusy(false);
			}
		}

		async function resetConversation() {
			if (isSending) return;
			hideError();
			setBusy(true);

			try {
				const response = await fetch("/api/v1/ai/assistant/reset", {
					method: "POST",
					credentials: "same-origin",
					headers: {
						"Content-Type": "application/json",
						Accept: "application/json",
						"X-CSRF-Token": readCsrfToken(),
					},
					body: JSON.stringify({}),
				});

				const json = await response.json().catch(() => null);
				if (!response.ok) {
					showError((json && json.message) || "Failed to restart conversation.");
					return;
				}

				const data = (json && json.data) || json;
				rebuildThread(data.messages || []);
				renderCriteriaPanel(data.criteriaChips || [], data.criteria || {});
				inputEl.value = "";
				updateCharCounter();
			} catch {
				showError("Network error while restarting conversation.");
			} finally {
				setBusy(false);
			}
		}

		inputEl.addEventListener("input", updateCharCounter);
		updateCharCounter();

		inputEl.addEventListener("keydown", (event) => {
			if (event.key === "Enter" && !event.shiftKey) {
				event.preventDefault();
				form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event("submit"));
			}
		});

		form.addEventListener("submit", (event) => {
			event.preventDefault();
			const msg = inputEl.value.trim();
			if (!msg) {
				showError("Please enter a travel request or pick a suggested prompt.");
				return;
			}
			if (msg.length > 800) {
				showError("Message cannot exceed 800 characters.");
				return;
			}
			inputEl.value = "";
			updateCharCounter();
			sendChatMessage({ message: msg });
		});

		if (resetBtn) {
			resetBtn.addEventListener("click", resetConversation);
		}

		if (retryBtn) {
			retryBtn.addEventListener("click", () => {
				if (lastAttemptPayload) {
					sendChatMessage(lastAttemptPayload, { showOptimisticUser: false });
				}
			});
		}

		// Delegated listeners for prompt chips, criteria removal, follow-ups, and alternatives buttons
		document.addEventListener("click", (event) => {
			const promptBtn = event.target.closest(".ai-prompt-chip");
			if (promptBtn) {
				const promptText = promptBtn.getAttribute("data-prompt") || "";
				if (promptText) {
					sendChatMessage({ message: promptText });
				}
				return;
			}

			const removeBtn = event.target.closest("[data-remove-chip]");
			if (removeBtn) {
				const cmd = removeBtn.getAttribute("data-remove-chip") || "";
				if (cmd) {
					sendChatMessage({ message: cmd });
				}
				return;
			}

			const altBtn = event.target.closest("[data-alternatives-id]");
			if (altBtn) {
				const refId = altBtn.getAttribute("data-alternatives-id");
				const refTitle = altBtn.getAttribute("data-alternatives-title") || "";
				if (refId) {
					sendChatMessage({
						message: "",
						referenceListingId: refId,
						referenceTitle: refTitle,
					});
				}
				return;
			}

			const followUpBtn = event.target.closest(".ai-followup-chip");
			if (followUpBtn) {
				const q = followUpBtn.getAttribute("data-followup") || "";
				if (/\bbudget\b/i.test(q)) {
					inputEl.value = "My budget is up to ₹5,000 per night";
				} else if (/\bdestination|city|where\b/i.test(q)) {
					inputEl.value = "I'd like to visit Manali";
				} else if (/\bguests?|group\b/i.test(q)) {
					inputEl.value = "We are 4 guests";
				} else if (/\bdates?|check-?in\b/i.test(q)) {
					const ci = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
					const co = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
					inputEl.value = `From ${ci} to ${co}`;
				} else {
					inputEl.value = "";
				}
				updateCharCounter();
				inputEl.focus();
			}
		});

		attachDynamicImageFallbacks(threadEl);
		scrollToBottom();
	});
})();
