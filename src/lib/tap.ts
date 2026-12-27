/**
 * Phone tap targets: under 640px (Tailwind `sm`), every button, select, text
 * input and tab inside the element gets at least 44px of height, and icon-only
 * buttons at least 44px of width. Desktop and tablet are untouched because all
 * rules are `max-sm:`. Put it on a page's or panel's outer wrapper.
 */
export const PHONE_TAPS =
  "max-sm:[&_:is(button,select,a[role=button],[role=tab],input:not([type=checkbox]):not([type=radio]))]:min-h-11 max-sm:[&_button]:min-w-11 max-sm:[&_input[type=checkbox]]:size-6";
