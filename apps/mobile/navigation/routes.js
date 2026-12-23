/**
 * The one place that knows where every module lives in the mobile app.
 *
 * Home's launcher, quick actions, the notification inbox, push taps and the "back" buttons all go through this file,
 * so a module is connected by adding one line here (and its screen under app/). Keep ids in step with the web app's
 * module list (apps/web/src/pages/app.js).
 *
 * Module kinds:
 *   native  has a real screen in the tab bar or in app/(others)
 *   web     the full experience is on the web app today; its screen is a hub that hands off to the web page
 *   soon    announced but not built anywhere yet; opens the "coming soon" screen
 */
import Constants from 'expo-constants';
import * as WebBrowser from 'expo-web-browser';

export const HOME = '/(tabs)/HomeScreen';
export const LANDING = '/(auth)/LandingScreen';
export const SIGN_IN = '/(auth)/SignInScreen';

const soon = (id) => ({ pathname: '/(others)/Soon', params: { id } });

/** module id -> expo-router href. Aliases cover the different ids web, Home and the backend use for one module. */
export const MODULE_ROUTES = {
  wallet: '/(tabs)/WalletScreen',
  rides: '/(tabs)/Rides', ride: '/(tabs)/Rides', logistics: '/(tabs)/Rides',
  eats: '/(tabs)/Food', food: '/(tabs)/Food',
  vendor: '/(others)/FoodVendor',
  market: '/(others)/Marketplace', marketplace: '/(others)/Marketplace',
  bills: '/(others)/Bills', split: '/(others)/Bills',
  haven: '/(others)/Haven',
  care: '/(others)/Care',
  directory: '/(others)/Directories', directories: '/(others)/Directories',
  counsel: '/(others)/Directories',
  profile: '/(others)/Profile',
  notifications: '/(others)/Notifications',
  talent: soon('talent'), brain: soon('brain'), stays: soon('stays'), handy: soon('handy'),
};

/** The href for a module id, or null for ids that are not a destination (e.g. Home's "all" which opens a panel). */
export function resolveModule(id) {
  return MODULE_ROUTES[String(id || '').toLowerCase()] ?? null;
}

export function openModule(router, id) {
  const href = resolveModule(id);
  if (!href) return false;
  router.push(href);
  return true;
}

/** Real back when there is history; otherwise (deep link, push tap, cold start) land on Home instead of nowhere. */
export function goBack(router) {
  if (router.canGoBack()) router.back();
  else router.replace(HOME);
}

/**
 * Where a notification should take you, based on the module recorded in its data. A bill notification also carries the
 * payment reference, so the tap opens that receipt (same as the "View receipt" button in the email on the web).
 */
export function routeForNotification(data) {
  if (!data) return null;
  const href = resolveModule(data.screen);
  if (href && String(data.screen).toLowerCase() === 'bills' && typeof data.reference === 'string') {
    return { pathname: href, params: { receipt: data.reference } };
  }
  return href;
}

// ---- hand-off to the web app ---------------------------------------------------------------------------------------

export const WEB_BASE_URL = (Constants.expoConfig?.extra?.webBaseUrl || 'https://thekapita.com').replace(/\/+$/, '');

export function webUrl(page = '') {
  return `${WEB_BASE_URL}/${String(page).replace(/^\/+/, '')}`;
}

/**
 * Legal pages and a few business tools only exist as web pages. They open in an in-app browser sheet
 * (SFSafariViewController / Chrome Custom Tabs) so the person never leaves theKapita.
 */
export function openWeb(page) {
  return WebBrowser.openBrowserAsync(webUrl(page), { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET }).catch(() => {});
}
