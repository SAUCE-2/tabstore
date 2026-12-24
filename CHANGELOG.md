# Changelog

## [1.3.0](https://github.com/SAUCE-2/tabstore/compare/v1.2.0...v1.3.0) (2026-12-24)


### Features

* **icons:** clearer logo, and show the button on Firefox's toolbar ([#138](https://github.com/SAUCE-2/tabstore/issues/138)) ([8d25230](https://github.com/SAUCE-2/tabstore/commit/8d252303e8680f09b3f4fd64d68bba9a709531ff))
* **icons:** new stacked-tabs icon and regenerated store images ([#101](https://github.com/SAUCE-2/tabstore/issues/101)) ([27fb5fc](https://github.com/SAUCE-2/tabstore/commit/27fb5fc46dc8ac9950ed302da26d8be15c8accea))
* **ui:** apply the Lynx Kiro colours in light and dark ([#98](https://github.com/SAUCE-2/tabstore/issues/98)) ([37e2118](https://github.com/SAUCE-2/tabstore/commit/37e2118c35b9104cb163f2d3eb1d8ef50100f40d))


### Bug Fixes

* **import:** bring back every saved tab from a JSON backup and say what was left out ([#134](https://github.com/SAUCE-2/tabstore/issues/134)) ([e533de0](https://github.com/SAUCE-2/tabstore/commit/e533de088ce1b7209f62658b3794c1328866a2ef))
* **popup:** keep private and normal tabs separate on Firefox for Android ([#137](https://github.com/SAUCE-2/tabstore/issues/137)) ([86527bb](https://github.com/SAUCE-2/tabstore/commit/86527bbdf6d6487476d36516500b45322149e9a6)), refs [#131](https://github.com/SAUCE-2/tabstore/issues/131)
* **restore:** keep a saved tab until it has replaced the current page ([#130](https://github.com/SAUCE-2/tabstore/issues/130)) ([ffb5338](https://github.com/SAUCE-2/tabstore/commit/ffb53384b0987bd801db67803d9fbb83a4f171d2))
* **save:** keep restored tabs when saving during a restore ([#124](https://github.com/SAUCE-2/tabstore/issues/124)) ([90d816d](https://github.com/SAUCE-2/tabstore/commit/90d816d1ce34fb892feeb97cf141ef30f049034e))
* **save:** never close a tab whose address isn't known yet ([#112](https://github.com/SAUCE-2/tabstore/issues/112)) ([d36cb8b](https://github.com/SAUCE-2/tabstore/commit/d36cb8b19a4986cd4c7732e8f87802005346124d))
* **save:** save every tab, not just the current one, from the button in Firefox for Android ([#135](https://github.com/SAUCE-2/tabstore/issues/135)) ([11d2e15](https://github.com/SAUCE-2/tabstore/commit/11d2e1542ecd20064162e55577fddd4e1c7c1a89))
* **sync:** fail when the endpoint doesn't answer like S3 storage ([#127](https://github.com/SAUCE-2/tabstore/issues/127)) ([2a24233](https://github.com/SAUCE-2/tabstore/commit/2a24233f43348be4348722f8f5e4d358575c078c))
* **sync:** keep the copy chosen in a conflict when the other browser has deleted it ([#132](https://github.com/SAUCE-2/tabstore/issues/132)) ([6a28ee9](https://github.com/SAUCE-2/tabstore/commit/6a28ee9751f383b863b9b5cf5454afc4fae2ab25))
* **sync:** keep this browser's copy of a conflict after it is deleted here ([#117](https://github.com/SAUCE-2/tabstore/issues/117)) ([7bd46ed](https://github.com/SAUCE-2/tabstore/commit/7bd46ed8ae4d00fec185928d410dc90e23af7c27))
* **sync:** stop offering Backblaze B2 and check that storage supports conditional writes ([#133](https://github.com/SAUCE-2/tabstore/issues/133)) ([341c70f](https://github.com/SAUCE-2/tabstore/commit/341c70f237032991785289772b49d4e53a185150))
* **tabs:** change only the collection a picked tab is in ([#128](https://github.com/SAUCE-2/tabstore/issues/128)) ([9c1b265](https://github.com/SAUCE-2/tabstore/commit/9c1b265e5efeb2ef80f70b6a6538c72785ec6d11))
* **ui:** say when saved tabs can't be read instead of showing none ([#120](https://github.com/SAUCE-2/tabstore/issues/120)) ([4f58200](https://github.com/SAUCE-2/tabstore/commit/4f58200406ec75cf62a4aa6fc3212665b5d74b82))
* **ui:** say when storage can't be read and offer Retry ([#129](https://github.com/SAUCE-2/tabstore/issues/129)) ([4e52840](https://github.com/SAUCE-2/tabstore/commit/4e5284034cec5bef30a342d2578e151b9aec51ae))
* **undo:** keep tabs added, moved or edited since the deletion ([#121](https://github.com/SAUCE-2/tabstore/issues/121)) ([ca82192](https://github.com/SAUCE-2/tabstore/commit/ca821928bff66dec5809c9b266a8cebfdfb06eed))

## [1.2.0](https://github.com/SAUCE-2/tabstore/compare/v1.1.0...v1.2.0) (2026-12-17)


### Features

* **onboarding:** submit entered details on Next and remove separate submit buttons ([#88](https://github.com/SAUCE-2/tabstore/issues/88)) ([56da2aa](https://github.com/SAUCE-2/tabstore/commit/56da2aa57cadcf939b410390288506aba6bdfe1a))
* open options in-page on the TabStore page ([#87](https://github.com/SAUCE-2/tabstore/issues/87)) ([4481dd2](https://github.com/SAUCE-2/tabstore/commit/4481dd233ee60fb6f3b53b4a9ca4a2fdb96eb04f))
* **sync:** add S3 bucket setup guide and UI links ([#92](https://github.com/SAUCE-2/tabstore/issues/92)) ([d20631b](https://github.com/SAUCE-2/tabstore/commit/d20631bf144b3484e30f60e6ae5a50266df533dd))
* **sync:** sync settings across browsers ([#86](https://github.com/SAUCE-2/tabstore/issues/86)) ([8ce7923](https://github.com/SAUCE-2/tabstore/commit/8ce792354b09869ae5d6ee8ffe706d129d6db5fc))


### Bug Fixes

* **onboarding:** move sync Skip for now to top and make Save the bottom-right CTA ([#85](https://github.com/SAUCE-2/tabstore/issues/85)) ([136954a](https://github.com/SAUCE-2/tabstore/commit/136954ae54d8a887460221dc58d61918ba1d7b36))
* prevent duplicate collections on repeated saves and speed up saving many tabs ([#89](https://github.com/SAUCE-2/tabstore/issues/89)) ([3563f22](https://github.com/SAUCE-2/tabstore/commit/3563f22860a00dfa722135404d9b77f1ce846eb4))
* reuse pending Firefox TabStore tabs and fix folder test race ([#90](https://github.com/SAUCE-2/tabstore/issues/90)) ([91fc5ec](https://github.com/SAUCE-2/tabstore/commit/91fc5ecb94106feb18386080409c8be79fc222c8))
* toggle tab selection when clicking a row ([#93](https://github.com/SAUCE-2/tabstore/issues/93)) ([c14338c](https://github.com/SAUCE-2/tabstore/commit/c14338c55c051edc55021f5982b15fe10ba2f7fc))
* **ui:** use StackMinus icon for Remove duplicates ([#83](https://github.com/SAUCE-2/tabstore/issues/83)) ([5f867ed](https://github.com/SAUCE-2/tabstore/commit/5f867ed798e8fe769dce86ea7e7449dfb42254a2))

## [1.1.0](https://github.com/SAUCE-2/tabstore/compare/v1.0.0...v1.1.0) (2026-12-08)


### Features

* move UI to React and Cloudflare Kumo, with per-collection header actions ([#74](https://github.com/SAUCE-2/tabstore/issues/74)) ([f7684d6](https://github.com/SAUCE-2/tabstore/commit/f7684d64987ccd17b33c20c492b5edcd1762b721))
* open item actions from a ⋯ button or right-click on each sidebar item ([#67](https://github.com/SAUCE-2/tabstore/issues/67)) ([59598d9](https://github.com/SAUCE-2/tabstore/commit/59598d91dd150156d4b3baf38cc84eed590029b6))
* open the TabStore page on the collection you just saved ([#69](https://github.com/SAUCE-2/tabstore/issues/69)) ([5a0e1c4](https://github.com/SAUCE-2/tabstore/commit/5a0e1c4ae2bc5b1bc2d345e2deaa469d591bc7bf))
* **tabstore:** show every collection from the sidebar's Collections heading ([#64](https://github.com/SAUCE-2/tabstore/issues/64)) ([da25ba4](https://github.com/SAUCE-2/tabstore/commit/da25ba4c00e44c292b087ed98a9db7970f972000))


### Bug Fixes

* drag a nested folder or collection to the top level from the sidebar ([#63](https://github.com/SAUCE-2/tabstore/issues/63)) ([54bac28](https://github.com/SAUCE-2/tabstore/commit/54bac284f613587e896f472fcc2e1ead5de7cd65))
* leave tabs the browser can't reopen, such as about:addons, open instead of saving them ([#65](https://github.com/SAUCE-2/tabstore/issues/65)) ([9b934fc](https://github.com/SAUCE-2/tabstore/commit/9b934fca6676b044ed2ed4eb2deb4fd56025b7c6))
* **sync:** keep another browser's deletion when a pass is cut off ([#75](https://github.com/SAUCE-2/tabstore/issues/75)) ([9c777a6](https://github.com/SAUCE-2/tabstore/commit/9c777a63cad3eca42130683d6e7d9efc6c9236e1))

## [1.0.0](https://github.com/SAUCE-2/tabstore/compare/v0.1.1...v1.0.0) (2026-12-07)


### Features

* add browser keyboard shortcuts and / to focus search ([#49](https://github.com/SAUCE-2/tabstore/issues/49)) ([1d01480](https://github.com/SAUCE-2/tabstore/commit/1d01480babe52cfc11c4cdd04abef83a3c98e1fe))
* add configurable copy-to-clipboard formats ([#50](https://github.com/SAUCE-2/tabstore/issues/50)) ([ed41797](https://github.com/SAUCE-2/tabstore/commit/ed4179760bdce58df2e59e2786e885f3c0a233a5))
* add lossless JSON backup/restore and validate URLs on import ([#56](https://github.com/SAUCE-2/tabstore/issues/56)) ([697ae19](https://github.com/SAUCE-2/tabstore/commit/697ae191cc8bdbd9501e323d5424e3eac816161e))
* add optional toolbar action popup ([#47](https://github.com/SAUCE-2/tabstore/issues/47)) ([761f2ac](https://github.com/SAUCE-2/tabstore/commit/761f2ace952668ff6af3d2350a326de02e95b61e))
* add privacy-first favicons for saved and popup tabs ([#54](https://github.com/SAUCE-2/tabstore/issues/54)) ([bb8161f](https://github.com/SAUCE-2/tabstore/commit/bb8161f0fe33d043df2ce16a7bfd70fdb8a3303e))
* add restore behaviour options ([#46](https://github.com/SAUCE-2/tabstore/issues/46)) ([48003e2](https://github.com/SAUCE-2/tabstore/commit/48003e2d21f7d5a534d06a7fec5ebeb89090abf5))
* add saving options for toolbar action, duplicates and pinned tabs ([#51](https://github.com/SAUCE-2/tabstore/issues/51)) ([25bf202](https://github.com/SAUCE-2/tabstore/commit/25bf202bab4e0a1ac0de8e1e3e35350e6b1f82fe))
* add Undo toast for destructive actions on the TabStore page ([#53](https://github.com/SAUCE-2/tabstore/issues/53)) ([56be55b](https://github.com/SAUCE-2/tabstore/commit/56be55bd33715d12b0a8eb0c9648eaa565f05ca4))
* add URL display density option for saved tabs ([#48](https://github.com/SAUCE-2/tabstore/issues/48)) ([6d2f80a](https://github.com/SAUCE-2/tabstore/commit/6d2f80afb8cbd6877b6a0453c8758506ad33c38b))
* save links dropped onto the TabStore page instead of an Open tabs panel ([#45](https://github.com/SAUCE-2/tabstore/issues/45)) ([208b4ea](https://github.com/SAUCE-2/tabstore/commit/208b4ead2469077af4df47e07052f2b590a67f89))
* search collection and folder names and show total saved tab count ([#58](https://github.com/SAUCE-2/tabstore/issues/58)) ([3f09b2c](https://github.com/SAUCE-2/tabstore/commit/3f09b2c63a957d5f1c8e445ea056949f11219be6))
* show the tabs of every collection in an open folder ([#36](https://github.com/SAUCE-2/tabstore/issues/36)) ([09a585a](https://github.com/SAUCE-2/tabstore/commit/09a585ab444195846c2a52f0ab19cbb10b8fc2b4))
* **sync:** encrypt synced collections end to end with an optional passphrase ([#44](https://github.com/SAUCE-2/tabstore/issues/44)) ([bae3afd](https://github.com/SAUCE-2/tabstore/commit/bae3afd66b43d0ae1238fd68718e18dbcda908f5))
* **sync:** sync nested folders alongside collections ([#57](https://github.com/SAUCE-2/tabstore/issues/57)) ([d6493de](https://github.com/SAUCE-2/tabstore/commit/d6493deb0f53083d206347ba76d9b580bb1dfe05))
* unify toolbar button options, add popup keep-open and per-window save-all ([#59](https://github.com/SAUCE-2/tabstore/issues/59)) ([0c8b511](https://github.com/SAUCE-2/tabstore/commit/0c8b511355005505b194e289cf1cb0cf306ad9cd))


### Bug Fixes

* declare optional Firefox data collection and guard Android APIs ([#55](https://github.com/SAUCE-2/tabstore/issues/55)) ([559d0e9](https://github.com/SAUCE-2/tabstore/commit/559d0e90266e9ed082ed4382f3a755e71a0e5c6e))
* match S3 provider presets on the endpoint hostname, not anywhere in the URL ([#41](https://github.com/SAUCE-2/tabstore/issues/41)) ([96dc991](https://github.com/SAUCE-2/tabstore/commit/96dc9913c86fb1304ddf372a5a19245de1739046))
* say sync uploads collections unencrypted, and let Firefox grant bucket access ([#37](https://github.com/SAUCE-2/tabstore/issues/37)) ([d122398](https://github.com/SAUCE-2/tabstore/commit/d12239883a51cdfc5046bd976ba7a7f8eb5748b9))
* show TabStore's menu when right-clicking a tab in the tab strip ([#38](https://github.com/SAUCE-2/tabstore/issues/38)) ([7065138](https://github.com/SAUCE-2/tabstore/commit/70651386f2eab3ab37135fe69b77d383fa43b669))
* **sync:** wait for edits in progress and stop restarting the sync alarm on every wake ([#39](https://github.com/SAUCE-2/tabstore/issues/39)) ([7f80ab3](https://github.com/SAUCE-2/tabstore/commit/7f80ab37fbee7c42dc97652701c88d8fb084210a))
* **test:** escape the request path in the browser tests' local site ([#43](https://github.com/SAUCE-2/tabstore/issues/43)) ([8b7e23e](https://github.com/SAUCE-2/tabstore/commit/8b7e23e23234ca9c5995f44174ab4d1df5dbda61))


### Miscellaneous Chores

* release 1.0.0 now that TabStore is on the Chrome Web Store ([#61](https://github.com/SAUCE-2/tabstore/issues/61)) ([02d8267](https://github.com/SAUCE-2/tabstore/commit/02d8267929d3d54dce47bf8c1250939bbe803b1f))

## [0.1.1](https://github.com/SAUCE-2/tabstore/compare/v0.1.0...v0.1.1) (2026-12-06)


### Features

* add guided onboarding flow with S3 sync setup ([#34](https://github.com/SAUCE-2/tabstore/issues/34)) ([b1b8adf](https://github.com/SAUCE-2/tabstore/commit/b1b8adf3a0b5a4587a21ae9d23c305be85757cbc))
* add icons to the TabStore page and move "Remove duplicates in all lists" to the top ([#20](https://github.com/SAUCE-2/tabstore/issues/20)) ([1395a8c](https://github.com/SAUCE-2/tabstore/commit/1395a8c2833ca10214c6f4873403612ef794c744))
* drag and drop tabs, collections and open tabs ([#27](https://github.com/SAUCE-2/tabstore/issues/27)) ([95ab651](https://github.com/SAUCE-2/tabstore/commit/95ab651e9b48a5d29d6dbdf9e07da8f66a2e8325))
* organise collections into nested folders in the sidebar tree ([#30](https://github.com/SAUCE-2/tabstore/issues/30)) ([5b4cb87](https://github.com/SAUCE-2/tabstore/commit/5b4cb87eeff1750407cd682608d52dece41274ed))
* restore in private windows, lock/star collections and S3 sync ([#33](https://github.com/SAUCE-2/tabstore/issues/33)) ([9a5ff22](https://github.com/SAUCE-2/tabstore/commit/9a5ff2280032eadf418a78514e7df3faba411106))
* rework the TabStore page with a sidebar, a More menu and an options page ([#23](https://github.com/SAUCE-2/tabstore/issues/23)) ([3c5ab85](https://github.com/SAUCE-2/tabstore/commit/3c5ab85bfd37f7ce7a1c4443b969d1544a36374b))
* save part of a window from the right-click menu, and never save chosen sites ([#22](https://github.com/SAUCE-2/tabstore/issues/22)) ([ad2426b](https://github.com/SAUCE-2/tabstore/commit/ad2426be08dc48f7a05afdd3087211d791bb7238))
* search saved tabs from the address bar ([#29](https://github.com/SAUCE-2/tabstore/issues/29)) ([c19dcb6](https://github.com/SAUCE-2/tabstore/commit/c19dcb60fb624df1bb386b7480df5c018973729f))
* select multiple saved tabs to open, move, copy or delete ([#25](https://github.com/SAUCE-2/tabstore/issues/25)) ([bdba711](https://github.com/SAUCE-2/tabstore/commit/bdba711c7cc4883a8ffc72306d17a295effe0fdc))

## 0.1.0 (2026-12-06)


### Features

* save a window's tabs into lists and restore them later ([#14](https://github.com/SAUCE-2/tabstore/issues/14)) ([320d3c2](https://github.com/SAUCE-2/tabstore/commit/320d3c2a674d5f11320926ab04dee509e3bae022))
