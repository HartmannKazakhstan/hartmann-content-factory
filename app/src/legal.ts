// Страницы /privacy и /terms (тикет 08: их адреса указаны в Branding Google; их же просят Meta и TikTok).
// Простые тексты на русском и английском, без входа в панель.
import type { Config } from "./config.ts";

const UPDATED = "21.12.2026";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function contact(config: Config, lang: "ru" | "en"): string {
  const mail = config.contactEmail ? `<a href="mailto:${esc(config.contactEmail)}">${esc(config.contactEmail)}</a>` : "";
  if (lang === "ru") return mail ? `Вопросы и запросы на удаление данных: ${mail}.` : "Вопросы и запросы на удаление данных — администратору сервиса в компании Hartmann Kazakhstan.";
  return mail ? `Questions and data deletion requests: ${mail}.` : "Questions and data deletion requests: contact the service administrator at Hartmann Kazakhstan.";
}

const PRIVACY_RU = (c: string) => `
<h1>Политика конфиденциальности</h1>
<p class="d">Контент-завод Hartmann Kazakhstan · обновлено ${UPDATED}</p>
<p>«Контент-завод» — внутренний сервис компании Hartmann Kazakhstan. Он публикует видео компании в её собственные аккаунты
(YouTube, Instagram, Facebook, Threads, TikTok, Telegram-канал) и собирает статистику этих аккаунтов. Сервисом пользуются только сотрудники компании.</p>
<h2>Какие данные обрабатываются</h2>
<ul>
<li><b>Сотрудники:</b> имя, логин, хеш пароля, Telegram ID для входа и уведомлений, IP-адрес и браузер при входе (журнал действий хранится 1 год).</li>
<li><b>Аккаунты компании на площадках:</b> токены доступа, которые выдают Google (YouTube), Meta (Instagram, Facebook, Threads), Buffer (TikTok) и Telegram после согласия администратора компании.</li>
<li><b>Через YouTube API и другие API площадок</b> сервис загружает видео компании, задаёт их названия и описания и читает статистику каналов и публикаций компании. Данные других пользователей YouTube и площадок сервис не собирает.</li>
<li><b>Тексты к видео</b> могут готовиться с помощью OpenAI: туда передаётся описание видео, без личных данных.</li>
</ul>
<h2>Как данные хранятся и кому передаются</h2>
<p>Данные хранятся на сервере компании; доступ — только у администраторов сервиса. Данные не продаются, не используются для рекламы
и передаются только площадкам, на которых публикуется видео компании, в объёме, нужном для публикации.</p>
<h2>Отзыв доступа и удаление</h2>
<p>Доступ к Google-аккаунту можно отозвать в любой момент на странице <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>,
к Meta — в настройках «Бизнес-интеграции». После отзыва или по запросу токены и полученные через API данные удаляются с сервера в течение 30 дней.</p>
<h2>YouTube</h2>
<p>Сервис использует YouTube API Services. Используя его, вы соглашаетесь с <a href="https://www.youtube.com/t/terms">Условиями использования YouTube</a>;
обработка данных Google описана в <a href="https://policies.google.com/privacy">Политике конфиденциальности Google</a>.</p>
<p>${c}</p>`;

const PRIVACY_EN = (c: string) => `
<h1>Privacy Policy</h1>
<p class="d">Hartmann Kazakhstan Content Factory · updated ${UPDATED}</p>
<p>Content Factory is an internal tool of Hartmann Kazakhstan. It publishes the company's own videos to the company's own accounts
(YouTube, Instagram, Facebook, Threads, TikTok, Telegram channel) and collects statistics of those accounts. Only company employees use it.</p>
<h2>Data we process</h2>
<ul>
<li><b>Employees:</b> name, login, password hash, Telegram ID for sign-in and notifications, IP address and browser at sign-in (activity log is kept for 1 year).</li>
<li><b>Company accounts on platforms:</b> access tokens issued by Google (YouTube), Meta (Instagram, Facebook, Threads), Buffer (TikTok) and Telegram after consent of the company administrator.</li>
<li><b>Through the YouTube API and other platform APIs</b> the service uploads the company's videos, sets their titles and descriptions, and reads statistics of the company's channels and posts. It does not collect data of other YouTube or platform users.</li>
<li><b>Video texts</b> may be drafted with OpenAI: only the video description is sent, without personal data.</li>
</ul>
<h2>Storage and sharing</h2>
<p>Data is stored on the company's server and is accessible only to service administrators. Data is not sold, not used for advertising,
and is shared only with the platforms where the company's videos are published, to the extent needed to publish them.</p>
<h2>Revoking access and deletion</h2>
<p>You can revoke access to a Google account at any time at <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>,
and to Meta in "Business integrations" settings. After revocation or on request, tokens and API data are deleted from the server within 30 days.</p>
<h2>YouTube</h2>
<p>This service uses YouTube API Services. By using it you agree to be bound by the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>;
see also the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>.</p>
<p>${c}</p>`;

const TERMS_RU = (c: string) => `
<h1>Условия использования</h1>
<p class="d">Контент-завод Hartmann Kazakhstan · обновлено ${UPDATED}</p>
<p>«Контент-завод» — внутренний сервис компании Hartmann Kazakhstan для публикации видео компании в её аккаунты и сбора их статистики.
Доступ получают только сотрудники по приглашению администратора.</p>
<ul>
<li>Пользователь отвечает за видео и тексты, которые отправляет на публикацию, и соблюдает правила каждой площадки.</li>
<li>Публикации идут только в аккаунты компании; на YouTube действуют <a href="https://www.youtube.com/t/terms">Условия использования YouTube</a>.</li>
<li>Компания может ограничить или прекратить доступ сотрудника к сервису в любой момент.</li>
<li>Сервис предоставляется «как есть»; компания старается, чтобы он работал без перерывов, но не гарантирует этого.</li>
<li>Как обрабатываются данные — в <a href="/privacy">Политике конфиденциальности</a>.</li>
</ul>
<p>${c}</p>`;

const TERMS_EN = (c: string) => `
<h1>Terms of Service</h1>
<p class="d">Hartmann Kazakhstan Content Factory · updated ${UPDATED}</p>
<p>Content Factory is an internal tool of Hartmann Kazakhstan for publishing the company's videos to its accounts and collecting their statistics.
Access is granted only to employees invited by an administrator.</p>
<ul>
<li>Users are responsible for the videos and texts they submit for publishing and must follow each platform's rules.</li>
<li>Content is published only to the company's accounts; on YouTube the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a> apply.</li>
<li>The company may limit or end an employee's access at any time.</li>
<li>The service is provided "as is"; the company aims for uninterrupted operation but does not guarantee it.</li>
<li>How data is handled is described in the <a href="/privacy">Privacy Policy</a>.</li>
</ul>
<p>${c}</p>`;

export function legalPage(page: "privacy" | "terms", config: Config): string {
  const ru = page === "privacy" ? PRIVACY_RU(contact(config, "ru")) : TERMS_RU(contact(config, "ru"));
  const en = page === "privacy" ? PRIVACY_EN(contact(config, "en")) : TERMS_EN(contact(config, "en"));
  const title = page === "privacy" ? "Политика конфиденциальности · Privacy Policy" : "Условия использования · Terms of Service";
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Hartmann Kazakhstan</title>
<style>
body{margin:0;background:#0f1012;color:#e8e8e6;font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:760px;margin:0 auto;padding:40px 20px 80px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 6px}
.d{color:#8b8d91;margin:0 0 20px}a{color:#c6f432}hr{border:0;border-top:1px solid #2a2c30;margin:48px 0}
nav{font-size:13px;color:#8b8d91;margin-bottom:28px}nav a{margin-right:14px}
</style></head><body><main>
<nav><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="#en">English</a></nav>
${ru}
<hr id="en">
<div lang="en">${en}</div>
</main></body></html>`;
}
