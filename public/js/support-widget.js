/* ==========================================================================
   MANZENIA CUSTOMER SUPPORT WIDGET & SHARED CHAT CLIENT
   Strict CSP compliance (zero inline handlers), XSS-safe DOM nodes, CSRF protected
   ========================================================================== */
(function () {
	"use strict";

	var SAFE_PATH_RX = /^\/(?!\/|\\)[^\s]*$/;

	function readCsrfToken() {
		if (typeof window.getCsrfToken === "function") {
			return window.getCsrfToken();
		}
		var meta = document.querySelector('meta[name="csrf-token"]');
		return meta ? meta.getAttribute("content") || "" : "";
	}

	function formatTime(isoOrDate) {
		try {
			var d = isoOrDate ? new Date(isoOrDate) : new Date();
			if (Number.isNaN(d.getTime())) d = new Date();
			return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
		} catch (_) {
			return "";
		}
	}

	function sanitizeInternalPath(target) {
		if (typeof target !== "string") return "";
		var trimmed = target.trim();
		return SAFE_PATH_RX.test(trimmed) ? trimmed : "";
	}

	function getLocalizedUiText(lang) {
		if (lang === "hi") {
			return {
				title: "मंज़ेनिया कस्टमर सपोर्ट",
				subtitle: "24/7 AI सहायता • हिंदी / English",
				placeholder: "अपना प्रश्न लिखें (बुकिंग, पेमेंट, रिफंड)...",
				sendLabel: "संदेश भेजें",
				typingText: "सहायता उत्तर तैयार हो रहा है...",
				resetConfirm: "क्या आप नई सहायता बातचीत शुरू करना चाहते हैं?",
				networkError: "नेटवर्क त्रुटि हुई। कृपया पुनः प्रयास करें या सपोर्ट टिकट बनाएं।",
				welcomeDefault:
					"नमस्ते! मैं मंज़ेनिया (Manzenia) का AI कस्टमर सपोर्ट असिस्टेंट हूँ। मैं बुकिंग, भुगतान, रद्दीकरण, रिफंड और लॉगिन में आपकी 24/7 मदद कर सकता हूँ।",
				prompts: [
					"मेरी बुकिंग रद्द करने पर रिफंड नियम क्या हैं?",
					"Razorpay या UPI से भुगतान कैसे करें?",
					"मेरा ईमेल OTP नहीं आया",
					"मेरी बुकिंग की स्थिति जाँचें",
				],
				ticketCta: "सपोर्ट टिकट बनाएं",
			};
		}
		return {
			title: "Manzenia Support",
			subtitle: "24/7 AI Help • English / हिंदी",
			placeholder: "Ask about bookings, payments, refunds...",
			sendLabel: "Send message",
			typingText: "Preparing support response...",
			resetConfirm: "Start a fresh customer support conversation?",
			networkError: "Unable to reach support right now. Please retry or create a support ticket.",
			welcomeDefault:
				"Hello! I am Manzenia's AI Customer Support Assistant. Ask me about bookings, payments, cancellations, refunds, login/OTP, or site navigation 24/7.",
			prompts: [
				"What is Manzenia's cancellation and refund policy?",
				"How do I pay via Razorpay or UPI?",
				"I need help logging in or verifying OTP",
				"Check the status of my booking",
			],
			ticketCta: "Create Support Ticket",
		};
	}

	function apiJson(method, url, body) {
		var headers = {
			Accept: "application/json",
			"X-Requested-With": "XMLHttpRequest",
		};
		var csrf = readCsrfToken();
		if (csrf && method !== "GET") {
			headers["X-CSRF-Token"] = csrf;
		}
		var options = {
			method: method,
			credentials: "same-origin",
			headers: headers,
		};
		if (body !== undefined && body !== null && method !== "GET") {
			headers["Content-Type"] = "application/json";
			options.body = JSON.stringify(body);
		}
		return window.fetch(url, options).then(function (res) {
			return res
				.json()
				.catch(function () {
					return { status: "error", message: "Unexpected server response." };
				})
				.then(function (payload) {
					return { ok: res.ok, status: res.status, payload: payload };
				});
		});
	}

	function appendFormattedMessageText(containerEl, rawText) {
		var text = String(rawText || "");
		var boldRx = /\*\*([^*\n]+)\*\*/g;
		var lastIdx = 0;
		var match;
		while ((match = boldRx.exec(text)) !== null) {
			if (match.index > lastIdx) {
				containerEl.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
			}
			var strong = document.createElement("strong");
			strong.textContent = match[1];
			containerEl.appendChild(strong);
			lastIdx = boldRx.lastIndex;
		}
		if (lastIdx < text.length) {
			containerEl.appendChild(document.createTextNode(text.slice(lastIdx)));
		}
	}

	function renderMessageNode(msg) {
		var role = msg && msg.role === "user" ? "user" : "assistant";
		var wrap = document.createElement("div");
		wrap.className = "mz-support-msg " + (role === "user" ? "is-user" : "is-assistant");

		var bubble = document.createElement("div");
		bubble.className = "mz-support-bubble";
		appendFormattedMessageText(bubble, (msg && msg.text) || "");
		wrap.appendChild(bubble);

		var actions = Array.isArray(msg && msg.suggestedActions) ? msg.suggestedActions : [];
		var citations = Array.isArray(msg && msg.citedArticles) ? msg.citedArticles : [];

		if (role === "assistant" && (actions.length > 0 || citations.length > 0)) {
			var chipBox = document.createElement("div");
			chipBox.className = "mz-support-meta-chips";

			citations.slice(0, 2).forEach(function (art) {
				var badge = document.createElement("span");
				badge.className = "badge rounded-pill bg-light text-secondary border";
				badge.textContent = "FAQ: " + String(art.title || art.slug || "Verified Guide");
				chipBox.appendChild(badge);
			});

			actions.slice(0, 3).forEach(function (act) {
				var safeTarget = sanitizeInternalPath(act && act.target);
				if (!safeTarget) return;
				var a = document.createElement("a");
				a.href = safeTarget;
				a.className = "mz-support-action-chip" + (act.type === "ticket" ? " is-ticket" : "");
				a.textContent = String(act.label || "Open");
				chipBox.appendChild(a);
			});

			wrap.appendChild(chipBox);
		}

		var ts = document.createElement("span");
		ts.className = "mz-support-msg-time";
		ts.textContent = formatTime(msg && msg.timestamp);
		wrap.appendChild(ts);

		return wrap;
	}

	function mountChatController(config) {
		var container = config.container;
		if (!container) return null;

		var messagesEl = config.messagesEl;
		var formEl = config.formEl;
		var inputEl = config.inputEl;
		var sendBtn = config.sendBtn;
		var typingEl = config.typingEl;
		var errorEl = config.errorEl;
		var errorTextEl = config.errorTextEl;
		var promptsEl = config.promptsEl;
		var resetBtn = config.resetBtn;
		var langButtons = config.langButtons || [];
		var statusDotEl = config.statusDotEl;
		var statusTextEl = config.statusTextEl;
		var ticketCalloutEl = config.ticketCalloutEl;
		var charCountEl = config.charCountEl;

		var currentLang = "en";
		var isBusy = false;
		var initialized = false;
		var latestMessages = [];

		function hideError() {
			if (errorEl) errorEl.classList.add("d-none");
		}

		function showError(msg) {
			if (errorTextEl) errorTextEl.textContent = String(msg || "");
			if (errorEl) errorEl.classList.remove("d-none");
		}

		function scrollMessages() {
			if (messagesEl) {
				messagesEl.scrollTop = messagesEl.scrollHeight;
			}
		}

		function setBusy(busy) {
			isBusy = Boolean(busy);
			if (sendBtn) sendBtn.disabled = isBusy;
			if (resetBtn) resetBtn.disabled = isBusy;
			if (typingEl) {
				typingEl.classList.toggle("d-none", !isBusy);
				if (isBusy) scrollMessages();
			}
		}

		function renderSuggestedPrompts(customPrompts) {
			if (!promptsEl) return;
			while (promptsEl.firstChild) promptsEl.removeChild(promptsEl.firstChild);
			var ui = getLocalizedUiText(currentLang);
			var list = Array.isArray(customPrompts) && customPrompts.length ? customPrompts : ui.prompts;
			list.slice(0, 4).forEach(function (promptText) {
				var btn = document.createElement("button");
				btn.type = "button";
				btn.className = "mz-support-prompt-btn";
				btn.textContent = String(promptText);
				btn.addEventListener("click", function () {
					if (isBusy || !inputEl) return;
					inputEl.value = String(promptText);
					updateCharCount();
					sendCurrentMessage();
				});
				promptsEl.appendChild(btn);
			});
		}

		function updateLanguageUi(lang) {
			currentLang = lang === "hi" ? "hi" : "en";
			var ui = getLocalizedUiText(currentLang);
			if (inputEl) inputEl.setAttribute("placeholder", ui.placeholder);
			if (typingEl) {
				var txt = typingEl.querySelector("[data-mz-typing-label]");
				if (txt) txt.textContent = ui.typingText;
			}
			langButtons.forEach(function (btn) {
				var isActive = btn.getAttribute("data-mz-lang") === currentLang;
				btn.setAttribute("aria-pressed", isActive ? "true" : "false");
				btn.classList.toggle("active", isActive);
				if (btn.classList.contains("btn")) {
					btn.classList.toggle("btn-forest", isActive);
					btn.classList.toggle("btn-outline-secondary", !isActive);
				}
			});
			if (!latestMessages.length) {
				renderThread([], ui.welcomeDefault);
			}
			renderSuggestedPrompts();
		}

		function updateCharCount() {
			if (charCountEl && inputEl) {
				charCountEl.textContent = String(inputEl.value.length) + " / 1000";
			}
		}

		function updateStatusBanner(enabled, availabilityMsg) {
			if (statusDotEl) {
				statusDotEl.classList.toggle("is-paused", !enabled);
			}
			if (statusTextEl) {
				if (enabled) {
					statusTextEl.textContent =
						currentLang === "hi"
							? "AI सहायता ऑनलाइन (24/7 स्वचालित)"
							: "AI Support Online (24/7 Automated)";
				} else {
					statusTextEl.textContent =
						availabilityMsg ||
						(currentLang === "hi"
							? "लाइव चैट अस्थायी रूप से रुकी हुई है"
							: "Live chatbot paused; FAQs & tickets open");
				}
			}
		}

		function renderThread(messages, welcomeText) {
			if (!messagesEl) return;
			while (messagesEl.firstChild) messagesEl.removeChild(messagesEl.firstChild);

			var ui = getLocalizedUiText(currentLang);
			latestMessages = Array.isArray(messages) ? messages : [];

			// Always display localized welcome message first
			messagesEl.appendChild(
				renderMessageNode({
					role: "assistant",
					text: welcomeText || ui.welcomeDefault,
					timestamp: new Date().toISOString(),
				})
			);

			latestMessages.forEach(function (msg) {
				messagesEl.appendChild(renderMessageNode(msg));
			});
			if (promptsEl) {
				promptsEl.classList.toggle("is-compact", latestMessages.length > 0);
			}
			scrollMessages();
		}

		function syncFromServer() {
			return apiJson("GET", "/support/api/chat").then(function (res) {
				initialized = true;
				if (!res.ok || !res.payload || !res.payload.data) {
					renderThread([]);
					renderSuggestedPrompts();
					return;
				}
				var data = res.payload.data;
				if (data.preferredLanguage === "hi" || data.preferredLanguage === "en") {
					currentLang = data.preferredLanguage;
				}
				updateStatusBanner(data.chatbotEnabled !== false, data.availabilityMessage);
				renderThread(data.messages || [], data.welcomeMessage);
				updateLanguageUi(currentLang);
				renderSuggestedPrompts(data.suggestedPrompts);
			});
		}

		function appendPendingConfirmationCard(pending) {
			if (!messagesEl || !pending || !pending.confirmActionId) return;
			var card = document.createElement("div");
			card.className = "p-2 mt-2 rounded-3 border bg-warning-subtle small";

			var title = document.createElement("div");
			title.className = "fw-semibold text-dark mb-1";
			title.textContent =
				currentLang === "hi"
					? "बुकिंग रद्दीकरण की पुष्टि आवश्यक है"
					: "Explicit Confirmation Required";
			card.appendChild(title);

			var sub = document.createElement("div");
			sub.className = "text-secondary mb-2";
			var stayName = String(pending.listingTitle || "Manzenia Stay");
			sub.textContent =
				currentLang === "hi"
					? stayName + " के लिए रद्दीकरण और पात्र रिफंड की पुष्टि करें।"
					: "Confirm cancelling " + stayName + " and processing any eligible refund.";
			card.appendChild(sub);

			var btnRow = document.createElement("div");
			btnRow.className = "d-flex flex-wrap gap-2";

			var confirmBtn = document.createElement("button");
			confirmBtn.type = "button";
			confirmBtn.className = "btn btn-danger btn-sm rounded-pill fw-semibold";
			confirmBtn.setAttribute("data-mz-confirm-cancel", String(pending.confirmActionId));
			confirmBtn.textContent =
				currentLang === "hi"
					? "रद्दीकरण की पुष्टि करें"
					: "Confirm Booking Cancellation";
			confirmBtn.addEventListener("click", function () {
				if (isBusy) return;
				confirmBtn.disabled = true;
				var confirmPhrase = currentLang === "hi" ? "हाँ रद्द करें" : "Confirm cancel";
				submitChatMessage(confirmPhrase, pending.confirmActionId);
			});
			btnRow.appendChild(confirmBtn);

			var deskLink = document.createElement("a");
			deskLink.href = "/support#booking-assistance";
			deskLink.className = "btn btn-outline-secondary btn-sm rounded-pill";
			deskLink.textContent =
				currentLang === "hi" ? "बुकिंग सहायता पृष्ठ" : "Manage at Booking Desk";
			btnRow.appendChild(deskLink);

			card.appendChild(btnRow);
			messagesEl.appendChild(card);
			scrollMessages();
		}

		function submitChatMessage(msgText, confirmActionId) {
			if (isBusy || !msgText) return;
			hideError();
			var ui = getLocalizedUiText(currentLang);

			// Optimistically render user bubble
			if (messagesEl) {
				messagesEl.appendChild(
					renderMessageNode({
						role: "user",
						text: msgText,
						timestamp: new Date().toISOString(),
					})
				);
			}
			setBusy(true);

			var bodyPayload = {
				message: msgText,
				language: currentLang,
				action: "message",
			};
			if (confirmActionId) {
				bodyPayload.confirmActionId = String(confirmActionId);
			}

			apiJson("POST", "/support/api/chat", bodyPayload)
				.then(function (res) {
					setBusy(false);
					if (!res.ok || !res.payload || !res.payload.data) {
						var errMsg =
							(res.payload && res.payload.message) || ui.networkError;
						showError(errMsg);
						return;
					}
					var data = res.payload.data;
					if (data.detectedLanguage === "hi" || data.detectedLanguage === "en") {
						currentLang = data.detectedLanguage;
						updateLanguageUi(currentLang);
					}
					updateStatusBanner(data.chatbotEnabled !== false, data.availabilityMessage);
					renderThread(data.messages || []);
					if (data.pendingConfirmation && data.pendingConfirmation.confirmActionId) {
						appendPendingConfirmationCard(data.pendingConfirmation);
					}
					if (Array.isArray(data.followUpQuestions) && data.followUpQuestions.length) {
						renderSuggestedPrompts(data.followUpQuestions);
					}
					if (ticketCalloutEl) {
						ticketCalloutEl.classList.toggle("d-none", !data.needsEscalation);
					}
				})
				.catch(function () {
					setBusy(false);
					showError(ui.networkError);
				});
		}

		function sendCurrentMessage() {
			if (!inputEl || isBusy) return;
			var msgText = inputEl.value.trim();
			if (!msgText) {
				showError(
					currentLang === "hi"
						? "कृपया अपना सहायता प्रश्न लिखें।"
						: "Please enter a customer support question."
				);
				return;
			}
			inputEl.value = "";
			updateCharCount();
			submitChatMessage(msgText);
		}

		function resetConversation() {
			if (isBusy) return;
			hideError();
			setBusy(true);
			apiJson("POST", "/support/api/chat/reset", { language: currentLang })
				.then(function (res) {
					setBusy(false);
					if (ticketCalloutEl) ticketCalloutEl.classList.add("d-none");
					if (res.ok && res.payload && res.payload.data) {
						var data = res.payload.data;
						renderThread(data.messages || [], data.welcomeMessage);
						renderSuggestedPrompts(data.suggestedPrompts);
					} else {
						renderThread([]);
					}
				})
				.catch(function () {
					setBusy(false);
					showError(getLocalizedUiText(currentLang).networkError);
				});
		}

		if (formEl) {
			formEl.addEventListener("submit", function (e) {
				e.preventDefault();
				sendCurrentMessage();
			});
		}

		if (inputEl) {
			inputEl.addEventListener("input", updateCharCount);
			inputEl.addEventListener("keydown", function (e) {
				if (e.key === "Enter" && !e.shiftKey) {
					e.preventDefault();
					sendCurrentMessage();
				}
			});
		}

		if (resetBtn) {
			var resetArmedTimer = null;
			var hadResetTextLabel = /\bReset\b/i.test(resetBtn.textContent || "");

			var disarmResetBtn = function () {
				if (resetArmedTimer) {
					clearTimeout(resetArmedTimer);
					resetArmedTimer = null;
				}
				resetBtn.removeAttribute("data-mz-reset-armed");
				while (resetBtn.firstChild) resetBtn.removeChild(resetBtn.firstChild);
				var icon = document.createElement("i");
				icon.className = "fa-solid fa-rotate-right";
				icon.setAttribute("aria-hidden", "true");
				resetBtn.appendChild(icon);
				if (hadResetTextLabel) {
					resetBtn.appendChild(document.createTextNode(" Reset"));
				}
			};

			resetBtn.addEventListener("click", function () {
				if (latestMessages.length === 0) {
					disarmResetBtn();
					resetConversation();
					return;
				}
				if (resetBtn.getAttribute("data-mz-reset-armed") === "true") {
					disarmResetBtn();
					resetConversation();
					return;
				}
				resetBtn.setAttribute("data-mz-reset-armed", "true");
				while (resetBtn.firstChild) resetBtn.removeChild(resetBtn.firstChild);
				resetBtn.textContent = currentLang === "hi" ? "पुष्टि?" : "Confirm?";
				resetArmedTimer = setTimeout(disarmResetBtn, 4000);
			});
		}

		langButtons.forEach(function (btn) {
			btn.addEventListener("click", function () {
				var target = btn.getAttribute("data-mz-lang") === "hi" ? "hi" : "en";
				updateLanguageUi(target);
			});
		});

		return {
			ensureLoaded: function () {
				if (!initialized) {
					return syncFromServer();
				}
				return Promise.resolve();
			},
			refresh: syncFromServer,
			setLanguage: updateLanguageUi,
		};
	}

	window.MzSupportUI = {
		apiJson: apiJson,
		sanitizeInternalPath: sanitizeInternalPath,
		getLocalizedUiText: getLocalizedUiText,
		mountChatController: mountChatController,
	};

	document.addEventListener("DOMContentLoaded", function () {
		var root = document.getElementById("mzSupportWidgetRoot");
		if (!root) return;

		var launcher = document.getElementById("mzSupportLauncherBtn");
		var panel = document.getElementById("mzSupportPanel");
		var minimizeBtn = document.getElementById("mzSupportMinBtn");
		var closeBtn = document.getElementById("mzSupportCloseBtn");
		var errorDismissBtn = document.getElementById("mzSupportErrorClose");
		var errorEl = document.getElementById("mzSupportWidgetError");

		var chatController = mountChatController({
			container: panel,
			messagesEl: document.getElementById("mzSupportWidgetMessages"),
			formEl: document.getElementById("mzSupportWidgetForm"),
			inputEl: document.getElementById("mzSupportWidgetInput"),
			sendBtn: document.getElementById("mzSupportWidgetSendBtn"),
			typingEl: document.getElementById("mzSupportWidgetTyping"),
			errorEl: errorEl,
			errorTextEl: document.getElementById("mzSupportWidgetErrorText"),
			promptsEl: document.getElementById("mzSupportWidgetPrompts"),
			resetBtn: document.getElementById("mzSupportWidgetResetBtn"),
			langButtons: Array.prototype.slice.call(
				root.querySelectorAll("[data-mz-lang]")
			),
			statusDotEl: document.getElementById("mzSupportWidgetStatusDot"),
			statusTextEl: document.getElementById("mzSupportWidgetStatusText"),
			ticketCalloutEl: document.getElementById("mzSupportWidgetTicketBanner"),
			charCountEl: document.getElementById("mzSupportWidgetCharCount"),
		});

		function openPanel() {
			if (!panel || !launcher) return;
			panel.classList.remove("d-none", "is-minimized");
			launcher.setAttribute("aria-expanded", "true");
			if (chatController) {
				chatController.ensureLoaded();
			}
			var input = document.getElementById("mzSupportWidgetInput");
			if (input) input.focus();
		}

		function closePanel() {
			if (!panel || !launcher) return;
			panel.classList.add("d-none");
			panel.classList.remove("is-minimized");
			launcher.setAttribute("aria-expanded", "false");
		}

		function toggleMinimize() {
			if (!panel) return;
			var isMin = panel.classList.toggle("is-minimized");
			if (minimizeBtn) {
				minimizeBtn.setAttribute("aria-label", isMin ? "Expand support chat" : "Minimize support chat");
			}
		}

		if (launcher) {
			launcher.addEventListener("click", function () {
				if (!panel) return;
				if (panel.classList.contains("d-none")) {
					openPanel();
				} else if (panel.classList.contains("is-minimized")) {
					openPanel();
				} else {
					closePanel();
				}
			});
		}

		if (minimizeBtn) {
			minimizeBtn.addEventListener("click", toggleMinimize);
		}
		if (closeBtn) {
			closeBtn.addEventListener("click", closePanel);
		}
		if (errorDismissBtn && errorEl) {
			errorDismissBtn.addEventListener("click", function () {
				errorEl.classList.add("d-none");
			});
		}

		// Quick Ticket Drawer inside Floating Widget
		var escalateBtn = document.getElementById("mzSupportWidgetEscalateBtn");
		var ticketDrawer = document.getElementById("mzSupportWidgetTicketDrawer");
		var closeDrawerBtn = document.getElementById("mzSupportCloseTicketDrawer");
		var quickTicketForm = document.getElementById("mzSupportQuickTicketForm");
		var quickTicketError = document.getElementById("mzQuickTicketError");
		var quickSubmitBtn = document.getElementById("mzQuickTicketSubmitBtn");
		var widgetMessagesEl = document.getElementById("mzSupportWidgetMessages");

		if (escalateBtn && ticketDrawer) {
			escalateBtn.addEventListener("click", function () {
				ticketDrawer.classList.toggle("d-none");
			});
		}
		if (closeDrawerBtn && ticketDrawer) {
			closeDrawerBtn.addEventListener("click", function () {
				ticketDrawer.classList.add("d-none");
			});
		}
		if (quickTicketForm) {
			quickTicketForm.addEventListener("submit", function (e) {
				e.preventDefault();
				if (quickTicketError) quickTicketError.classList.add("d-none");
				if (quickSubmitBtn) quickSubmitBtn.disabled = true;

				var subjectEl = document.getElementById("mzQuickTicketSubject");
				var descEl = document.getElementById("mzQuickTicketDesc");

				var body = {
					subject: subjectEl ? subjectEl.value.trim() : "",
					description: descEl ? descEl.value.trim() : "",
					source: "chatbot",
				};

				apiJson("POST", "/support/api/tickets", body)
					.then(function (res) {
						if (quickSubmitBtn) quickSubmitBtn.disabled = false;
						if (res.status === 401) {
							if (quickTicketError) {
								quickTicketError.textContent = "Please log in to create a support ticket.";
								quickTicketError.classList.remove("d-none");
							}
							if (widgetMessagesEl) {
								widgetMessagesEl.appendChild(
									renderMessageNode({
										role: "assistant",
										text: "Support tickets can only be generated after logging in to your Manzenia account.",
										suggestedActions: [
											{
												type: "login",
												label: "Log In to Create Ticket",
												target: "/login?next=%2Fsupport%23ticket-form",
											},
										],
										timestamp: new Date().toISOString(),
									})
								);
								widgetMessagesEl.scrollTop = widgetMessagesEl.scrollHeight;
							}
							return;
						}
						if (!res.ok || !res.payload || !res.payload.data || !res.payload.data.ticket) {
							if (quickTicketError) {
								quickTicketError.textContent =
									(res.payload && res.payload.message) || "Could not create support ticket.";
								quickTicketError.classList.remove("d-none");
							}
							return;
						}
						var tData = res.payload.data;
						var tId = tData.ticket.ticketId;
						if (ticketDrawer) ticketDrawer.classList.add("d-none");
						quickTicketForm.reset();

						if (widgetMessagesEl) {
							var infoMsg = "Support ticket " + tId + " created cleanly.";
							widgetMessagesEl.appendChild(
								renderMessageNode({
									role: "assistant",
									text: infoMsg,
									suggestedActions: [
										{
											type: "ticket",
											label: "Open Ticket " + tId,
											target: "/support/tickets/" + tId,
										},
									],
									timestamp: new Date().toISOString(),
								})
							);
							widgetMessagesEl.scrollTop = widgetMessagesEl.scrollHeight;
						}
					})
					.catch(function () {
						if (quickSubmitBtn) quickSubmitBtn.disabled = false;
						if (quickTicketError) {
							quickTicketError.textContent = "Network error while creating ticket.";
							quickTicketError.classList.remove("d-none");
						}
					});
			});
		}

		// Close panel cleanly on Escape key
		document.addEventListener("keydown", function (e) {
			if (e.key === "Escape" && panel && !panel.classList.contains("d-none")) {
				closePanel();
			}
		});
	});
})();
