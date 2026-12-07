/* Isolated client script for Admin Customer Support Knowledge Base & Settings */
(function () {
	"use strict";

	document.addEventListener("DOMContentLoaded", function () {
		// Confirmation handler for destructive or global availability actions
		document.querySelectorAll("form[data-support-confirm]").forEach(function (form) {
			form.addEventListener("submit", function (event) {
				var message = form.getAttribute("data-support-confirm");
				if (message && !window.confirm(message)) {
					event.preventDefault();
				}
			});
		});

		// Knowledge Form: live customer preview (XSS-safe textContent updates)
		var kbForm = document.getElementById("supportKnowledgeForm");
		if (kbForm) {
			var previewLangButtons = document.querySelectorAll("[data-preview-lang-btn]");
			var currentPreviewLang = "en";

			var renderMultilineContent = function (container, rawText) {
				while (container.firstChild) {
					container.removeChild(container.firstChild);
				}
				var lines = String(rawText || "").split(/\r?\n/);
				lines.forEach(function (line, idx) {
					var trimmed = line.trim();
					if (!trimmed) return;
					var p = document.createElement("p");
					p.className = idx === lines.length - 1 ? "mb-0" : "mb-2";
					p.textContent = trimmed;
					container.appendChild(p);
				});
			};

			var updateLivePreview = function () {
				var titleEl = document.getElementById("kbLivePreviewTitle");
				var summaryEl = document.getElementById("kbLivePreviewSummary");
				var contentEl = document.getElementById("kbLivePreviewContent");
				var langBadgeEl = document.getElementById("kbLivePreviewLangBadge");
				var fallbackNoteEl = document.getElementById("kbLivePreviewFallbackNote");
				if (!titleEl || !summaryEl || !contentEl) return;

				var enTitle = (document.getElementById("kbTitle") || {}).value || "";
				var enSummary = (document.getElementById("kbSummary") || {}).value || "";
				var enContent = (document.getElementById("kbContent") || {}).value || "";

				var hiTitle = (document.getElementById("kbHiTitle") || {}).value || "";
				var hiSummary = (document.getElementById("kbHiSummary") || {}).value || "";
				var hiContent = (document.getElementById("kbHiContent") || {}).value || "";

				if (currentPreviewLang === "hi") {
					var hasHi = Boolean(hiTitle.trim() && hiContent.trim());
					titleEl.textContent = hiTitle.trim() || enTitle.trim() || "Untitled Knowledge Entry";
					summaryEl.textContent = hiSummary.trim() || (hasHi ? "" : enSummary.trim());
					renderMultilineContent(contentEl, hiContent.trim() || enContent.trim() || "Enter answer content to preview...");
					if (langBadgeEl) {
						langBadgeEl.textContent = hasHi ? "Hindi (hi)" : "English Fallback";
					}
					if (fallbackNoteEl) {
						fallbackNoteEl.classList.toggle("d-none", hasHi);
					}
				} else {
					titleEl.textContent = enTitle.trim() || "Untitled Knowledge Entry";
					summaryEl.textContent = enSummary.trim() || "Short summary will appear here.";
					renderMultilineContent(contentEl, enContent.trim() || "Enter answer content to preview...");
					if (langBadgeEl) {
						langBadgeEl.textContent = "English (en)";
					}
					if (fallbackNoteEl) {
						fallbackNoteEl.classList.add("d-none");
					}
				}

				var badgePublished = document.getElementById("kbLivePreviewStatusBadge");
				var isPublishedBox = document.getElementById("kbIsPublished");
				if (badgePublished && isPublishedBox) {
					badgePublished.textContent = isPublishedBox.checked ? "Published" : "Draft";
					badgePublished.className = isPublishedBox.checked
						? "badge rounded-pill bg-success-subtle text-success border border-success-subtle"
						: "badge rounded-pill bg-warning-subtle text-warning-emphasis border border-warning-subtle";
				}
			};

			previewLangButtons.forEach(function (btn) {
				btn.addEventListener("click", function () {
					currentPreviewLang = btn.getAttribute("data-preview-lang-btn") === "hi" ? "hi" : "en";
					previewLangButtons.forEach(function (b) {
						var active = b === btn;
						b.classList.toggle("btn-forest", active);
						b.classList.toggle("btn-outline-secondary", !active);
					});
					updateLivePreview();
				});
			});

			kbForm.addEventListener("input", updateLivePreview);
			kbForm.addEventListener("change", updateLivePreview);
			updateLivePreview();
		}

		// Knowledge Preview Page: client-side quick language switcher
		var previewPage = document.getElementById("supportKnowledgePreviewPage");
		if (previewPage) {
			var pageLangButtons = previewPage.querySelectorAll("[data-page-lang-toggle]");
			var enPane = document.getElementById("previewPaneEn");
			var hiPane = document.getElementById("previewPaneHi");
			pageLangButtons.forEach(function (btn) {
				btn.addEventListener("click", function () {
					var lang = btn.getAttribute("data-page-lang-toggle");
					pageLangButtons.forEach(function (b) {
						var isActive = b === btn;
						b.classList.toggle("btn-forest", isActive);
						b.classList.toggle("btn-forest-outline", !isActive);
					});
					if (enPane && hiPane) {
						if (lang === "both") {
							enPane.classList.remove("d-none");
							hiPane.classList.remove("d-none");
						} else if (lang === "hi") {
							enPane.classList.add("d-none");
							hiPane.classList.remove("d-none");
						} else {
							enPane.classList.remove("d-none");
							hiPane.classList.add("d-none");
						}
					}
				});
			});
		}
	});
})();
