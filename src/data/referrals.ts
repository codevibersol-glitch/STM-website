import type { IconName } from '../components/Icon';
import { PRICING, formatPrice, plan } from './pricing.ts';
import { RISK_ANSWER, TELEGRAM_HANDLE } from './site.ts';

const program = PRICING.referral;
const flex = formatPrice(plan('flex').price);
const go = formatPrice(plan('go').price);
const founder = formatPrice(plan('founder').price);
const flexEarn = formatPrice(program.flexEarnEur);
const goEarn = formatPrice(program.goEarnEur);
const founderEarn = formatPrice(program.founderEarnEur);
const creditMin = formatPrice(program.creditMinEur);
const cashMin = formatPrice(program.cashMinEur);

export const REFERRAL_PAGE = {
  eyebrow: 'Referrals',
  title: `Refer a friend, earn ${program.ratePercent}% every month they stay.`,
  lead: 'Share your link. When a new account signs up through it and pays for FLEX, GO or Founder, you earn a share of what they actually pay. The share continues for as long as they keep paying.',
  ctaSignedOut: 'Create an account',
  ctaSignedIn: 'Copy your link',
  navLabel: `Earn ${program.ratePercent}%`,
  promoTitle: `Refer a friend, earn ${program.ratePercent}% every month`,
  promoText: 'Share your link. You earn a share of every FLEX and GO payment while they stay subscribed, and once if they buy Founder.',
  promoCta: 'See how it works',
  homeTitle: `Earn ${program.ratePercent}% every month they stay`,
  homeLead: 'Share your link with someone new. When they keep a paid plan, you earn a share of what they actually pay.',
  homeCta: 'See how referrals work',
  homePayout: `Credit from ${creditMin} or cash from ${cashMin}`,
  homeSteps: [
    { icon: 'plane' as IconName, title: 'Share your link', text: 'Every account has one link. Send it to someone who does not have STM yet.' },
    { icon: 'key' as IconName, title: 'Friend subscribes', text: 'They create a new account and pay for FLEX, GO, or Founder.' },
    { icon: 'bag' as IconName, title: 'You earn', text: `You earn ${program.ratePercent}% of each payment for as long as they stay subscribed.` },
  ],
  stepsTitle: 'How it works',
  steps: [
    { icon: 'key' as IconName, title: 'Get your link', text: 'Create an account. Every account gets one code and one link.' },
    { icon: 'plane' as IconName, title: 'Share it', text: 'Send the link, or let them type the code when they create an account.' },
    {
      icon: 'bag' as IconName,
      title: 'Earn while they stay',
      text: `They subscribe. You earn ${program.ratePercent}% of every payment, each month, for as long as they keep paying.`,
    },
  ],
  exampleTitle: `${program.exampleReferrals} GO referrals`,
  exampleEarn: formatPrice(program.exampleGoMonthlyEur),
  exampleNote: 'a month, before any refund',
  earnTitle: 'What you earn',
  earnIntro: `The share is ${program.ratePercent}% of the cash collected for that payment, excluding tax. A discount lowers the amount. A refund lowers it too. Fees are not taken off the top.`,
  earnRows: [
    { plan: 'FLEX', price: flex, earn: flexEarn, when: 'each month they stay on FLEX' },
    { plan: 'GO', price: go, earn: goEarn, when: 'each month they stay on GO' },
    { plan: 'Founder', price: founder, earn: founderEarn, when: 'once, when they buy Founder' },
  ],
  paidTitle: 'When you get paid',
  paidBody: `Each earning waits ${program.holdDays} days, so a refund in that window can be taken back. After that it is available. If they cancel, new earnings stop. If they subscribe again later, earnings start again. The attachment does not expire.`,
  takeTitle: 'How to take it',
  takeIntro: 'You choose credit or cash every time you withdraw. The amount starts as your full available balance.',
  creditTitle: 'Account credit',
  creditBody: `The minimum is ${creditMin} for credit. We add the amount to your Stripe customer balance in EUR. Stripe applies it to your next subscription invoice. It cannot pay for a Founder purchase, it is not cash, and it cannot be converted later. If you pay for STM with crypto and have a monthly plan, you can turn credit into extra days on that plan instead.`,
  cashTitle: 'Cash',
  cashBody: `The minimum is ${cashMin} for cash. Cash is sent in EUR through Stripe to a connected account after you finish setup. It waits out the hold. Risk rules can pause a payout and retry it on their own. You can have one open cash request at a time.`,
  rulesTitle: 'Rules and fair play',
  rules: [
    'You cannot refer yourself, another account you control, or a card that already paid on your account.',
    'A new account only. People who already had an account are not attached afterwards.',
    'Refunds and lost card disputes reverse the matching earning, including after it was paid out. The balance can go negative and is taken from later earnings.',
    'Cash can be paused by a risk rule, such as a new account, a recent reversal, or a shared card. A paused payout retries on its own.',
    'No spam, no unsolicited messages, and no ads on the STM name.',
    RISK_ANSWER,
    'Do not claim the tool is hidden, free of account risk, or endorsed. The risk answer applies to anyone you refer. Breaking these rules can forfeit earnings.',
  ],
  cookieTitle: 'The referral cookie',
  cookieBody: `A referral link does not set a cookie by itself. If you choose to remember it, the site stores a first-party cookie named stm_ref for ${program.cookieDays} days. The cookie holds the code only. It is used to attach a new account to the person who shared the link. A saved code is used when that code is still active. A code typed at signup is used only when there is no saved code, or the saved code is no longer active. The cookie is not used to advertise to you.`,
  termsTitle: 'Program terms',
  terms: [
    `This program pays ${program.ratePercent}% of collected FLEX and GO payments for the life of that subscription, and ${program.ratePercent}% once on Founder. Only those three plans count.`,
    'A saved referral code is used when that code is still active. A code typed at signup is used only when there is no saved code, or the saved code is no longer active. After the new account is created, the attachment is locked. One referrer per account.',
    `Earnings are held ${program.holdDays} days. Credit withdrawals start at ${creditMin} and cash withdrawals start at ${cashMin} per request.`,
    'Self-referral, fake accounts, shared cards, and disposable email addresses earn nothing. We may hold or cancel earnings, disable a code, and refuse a payout when activity looks like fraud or breaks these terms.',
    'You are responsible for your own tax. These terms are not tax advice.',
    'We can change or end the program, including the rate for future payments. Earnings already recorded keep the rate stored on them. We will say so on this page when the terms change.',
  ],
  faqTitle: 'Questions',
  faq: [
    {
      q: 'Does the earning expire?',
      a: 'No. It continues for as long as the referred account keeps paying. It stops when they stop.',
    },
    {
      q: 'What if they cancel and come back?',
      a: 'The attachment stays. Earnings resume on the next payment.',
    },
    {
      q: 'What if they refund?',
      a: 'The matching earning is reversed. If it was already paid to you, your balance goes down by that amount and later earnings pay it back.',
    },
    {
      q: 'Can I refer myself?',
      a: 'No. Your own account, a look-alike email, or your own card does not earn.',
    },
    {
      q: 'How do I get paid?',
      a: `Choose account credit (from ${creditMin}) or cash (from ${cashMin}). Credit is a Stripe balance on a later invoice. Cash is sent in EUR by Stripe to a connected account after you finish setup.`,
    },
    {
      q: 'Do I owe tax?',
      a: 'You are responsible for tax on what you earn. Ask your own adviser. We do not withhold tax in this version.',
    },
    {
      q: 'What does the cookie do?',
      a: `Only if you agree, stm_ref remembers a referral code for ${program.cookieDays} days so a new account can be attached. It stores the code and nothing else.`,
    },
  ],
  support: `Questions go to ${TELEGRAM_HANDLE} on Telegram.`,
  shareText: 'I use STM for the repetitive parts of WoW Forever. Here is my link:',
} as const;
