/* ==========================================================================
   MANZENIA DEDICATED /support PAGE CONTROLLER
   Reuses window.MzSupportUI without inline handlers or XSS sinks
   ========================================================================== */
(function () {
	"use strict";

	document.addEventListener("DOMContentLoaded", function () {
		var shared = window.MzSupportUI;
		if (!shared) return;

		// 1. Mount Dedicated Page Chatbot Interface (and hide redundant floating launcher)
		var widgetRoot = document.getElementById("mzSupportWidgetRoot");
		if (widgetRoot) {
			widgetRoot.classList.add("d-none");
		}
		var pageChatCard = document.getElementById("mzSupportPageChatCard");
		if (pageChatCard) {
			var pageErrorEl = document.getElementById("mzSupportPageError");
			var pageErrorClose = document.getElementById("mzSupportPageErrorClose");
			var pageChat = shared.mountChatController({
				container: pageChatCard,
				messagesEl: document.getElementById("mzSupportPageMessages"),
				formEl: document.getElementById("mzSupportPageForm"),
				inputEl: document.getElementById("mzSupportPageInput"),
				sendBtn: document.getElementById("mzSupportPageSendBtn"),
				typingEl: document.getElementById("mzSupportPageTyping"),
				errorEl: pageErrorEl,
				errorTextEl: document.getElementById("mzSupportPageErrorText"),
				promptsEl: document.getElementById("mzSupportPagePrompts"),
				resetBtn: document.getElementById("mzSupportPageResetBtn"),
				langButtons: Array.prototype.slice.call(
					pageChatCard.querySelectorAll("[data-mz-lang]")
				),
				statusDotEl: document.getElementById("mzSupportPageStatusDot"),
				statusTextEl: document.getElementById("mzSupportPageStatusText"),
				ticketCalloutEl: document.getElementById("mzSupportPageTicketBanner"),
				charCountEl: document.getElementById("mzSupportPageCharCount"),
			});

			if (pageChat) {
				pageChat.ensureLoaded();
			}

			if (pageErrorClose && pageErrorEl) {
				pageErrorClose.addEventListener("click", function () {
					pageErrorEl.classList.add("d-none");
				});
			}
		}

		// 2. Dynamic FAQ & Category Browser on /support
		var faqForm = document.getElementById("mzSupportFaqSearchForm");
		var faqQueryInput = document.getElementById("mzSupportFaqSearchInput");
		var faqListContainer = document.getElementById("mzSupportFaqList");
		var faqCategoryBtns = Array.prototype.slice.call(
			document.querySelectorAll("[data-mz-faq-cat]")
		);
		var faqLangSelect = document.getElementById("mzSupportFaqLangSelect");
		var faqCountBadge = document.getElementById("mzSupportFaqResultCount");

		var activeCategory = faqForm ? faqForm.getAttribute("data-initial-cat") || "all" : "all";

		function renderFaqItems(items) {
			if (!faqListContainer) return;
			while (faqListContainer.firstChild) {
				faqListContainer.removeChild(faqListContainer.firstChild);
			}
			if (faqCountBadge) {
				faqCountBadge.textContent = String((items && items.length) || 0) + " articles";
			}

			if (!Array.isArray(items) || !items.length) {
				var emptyBox = document.createElement("div");
				emptyBox.className = "card border-0 shadow-sm rounded-4 p-4 text-center";
				var title = document.createElement("h3");
				title.className = "h6 fw-bold text-dark mb-1";
				title.textContent = "No matching FAQs found";
				var sub = document.createElement("p");
				sub.className = "small text-muted mb-0";
				sub.textContent =
					"Try another keyword, switch category/language, or ask the AI Customer Support chatbot above.";
				emptyBox.appendChild(title);
				emptyBox.appendChild(sub);
				faqListContainer.appendChild(emptyBox);
				return;
			}

			items.forEach(function (item) {
				var card = document.createElement("article");
				card.className = "card border-0 shadow-sm rounded-4 mb-3";

				var body = document.createElement("div");
				body.className = "card-body p-4";

				var metaRow = document.createElement("div");
				metaRow.className = "d-flex flex-wrap align-items-center gap-2 mb-2";

				var catBadge = document.createElement("span");
				catBadge.className = "badge rounded-pill bg-light text-forest border text-uppercase";
				catBadge.textContent = String(item.category || "general");
				metaRow.appendChild(catBadge);

				if (item.isOfficialPolicy) {
					var polBadge = document.createElement("span");
					polBadge.className = "badge rounded-pill bg-info-subtle text-info-emphasis border border-info-subtle";
					polBadge.textContent = "Official Policy";
					metaRow.appendChild(polBadge);
				}

				var heading = document.createElement("h3");
				heading.className = "h5 fw-bold text-dark mb-2";
				heading.textContent = String(item.title || "");

				var contentWrap = document.createElement("div");
				contentWrap.className = "text-secondary small";
				String(item.content || "")
					.split(/\r?\n/)
					.forEach(function (line) {
						var trimmed = line.trim();
						if (!trimmed) return;
						var p = document.createElement("p");
						p.className = "mb-2";
						p.textContent = trimmed;
						contentWrap.appendChild(p);
					});

				body.appendChild(metaRow);
				body.appendChild(heading);
				body.appendChild(contentWrap);

				var safePolicyUrl = shared.sanitizeInternalPath(item.policySourceUrl);
				if (safePolicyUrl) {
					var linkWrap = document.createElement("div");
					linkWrap.className = "mt-3 pt-2 border-top";
					var a = document.createElement("a");
					a.href = safePolicyUrl;
					a.className = "small fw-semibold text-decoration-none text-success";
					a.textContent = "Read full verified policy page (" + safePolicyUrl + ")";
					linkWrap.appendChild(a);
					body.appendChild(linkWrap);
				}

				card.appendChild(body);
				faqListContainer.appendChild(card);
			});
		}

		function fetchAndRenderKnowledge() {
			var q = faqQueryInput ? faqQueryInput.value.trim() : "";
			var lang = faqLangSelect ? faqLangSelect.value : "en";
			var params = new URLSearchParams();
			if (q) params.set("q", q);
			if (activeCategory && activeCategory !== "all") params.set("category", activeCategory);
			params.set("language", lang === "hi" ? "hi" : "en");
			params.set("limit", "12");

			shared.apiJson("GET", "/support/api/knowledge?" + params.toString()).then(function (res) {
				if (res.ok && res.payload && res.payload.data) {
					renderFaqItems(res.payload.data.items || []);
				}
			});
		}

		if (faqForm) {
			faqForm.addEventListener("submit", function (e) {
				e.preventDefault();
				fetchAndRenderKnowledge();
			});
		}

		if (faqLangSelect) {
			faqLangSelect.addEventListener("change", fetchAndRenderKnowledge);
		}

		faqCategoryBtns.forEach(function (btn) {
			btn.addEventListener("click", function () {
				activeCategory = btn.getAttribute("data-mz-faq-cat") || "all";
				faqCategoryBtns.forEach(function (other) {
					other.classList.toggle("is-active", other === btn);
				});
				fetchAndRenderKnowledge();
			});
		});
	});
})();
