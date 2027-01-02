# Changelog

All notable changes to `dcc-mcp-desktop` (**DCC Buddy**) are documented in this file.

## [0.1.21](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.20...v0.1.21) (2027-01-02)


### Features

* **automation:** add read-only readiness diagnostics to agent-session ([677d9b5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/677d9b5c8984f83c57be4854cdbe26b93f0bdf21))
* **automation:** add read-only readiness diagnostics to agent-session ([a7172fd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a7172fd86e55ba6ae3f8485b74a145a0ea4b1a4f))
* enforce static sidecar delivery across platforms ([463de4c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/463de4c540eeb215eba5a6084bf3ef890b4e593a))
* enforce static sidecar delivery and bind session permissions ([9a0f251](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9a0f25148ff85772e58353917c32e8272db97942))
* expose conversation display receipts and local permission diagnostics ([#415](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/415)) ([6e6eaf7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6e6eaf7ae09aaac75788de5aac66d0a85e3b4c24))
* **onboarding:** guide first-time users to a verified read-only task ([#443](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/443)) ([e33061c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e33061c95fe6d7bab54dd0f2c2dff5967304899a))
* use shared AuroraView workspace controls and icons ([#425](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/425)) ([8f30cb0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8f30cb0cddb309ad2d2132cbfa076dbfa2009a71))
* verify temporary chats and reconcile session changes and voice approvals ([#410](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/410)) ([4a135d4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4a135d4533a609441d2447323240bbeab52f1f8d))
* **voice:** share personal-agent-core voice kernel and improve live-call rejection & effort recovery ([#426](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/426)) ([de04dea](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/de04deafdbd4dc0885d95027aede2efd45ea0c1b))
* **workspace:** quote exact selected document text ([#465](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/465)) ([ac57dce](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ac57dce103a10355960d6f48ed7c6184ec6777af))
* **workspace:** scope contextual prompt card actions ([#466](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/466)) ([c7d69ab](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c7d69ab98add39d4c5e1c9a3f165dbbcac0e055a))


### Bug Fixes

* address static sidecar validation and updater recovery review findings ([8c54428](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8c544285300264fa2c65e9e017cc17cfb58b56be))
* **chat:** preserve root-denial guidance and harden cold-start retry ([#447](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/447)) ([3b8c1e6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3b8c1e6eda5ddc1267fd24e19a43c21bc4d6a408))
* **chat:** reconcile timeline receipts and block duplicate retry of completed runs ([#431](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/431)) ([da7a8fd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/da7a8fd05222aa66577db5956ab26ed690dcb003))
* establish companion IPC readiness before smoke emission ([#456](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/456)) ([765ab76](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/765ab76829740d07b80c0bb23676e4c44b87479d))
* harden shared workspace integrations ([#433](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/433)) ([2b6bc34](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2b6bc3458babe6287ec25aaf4d5fa9ec7b37a7d5))
* isolate portable preview from installed updater ([#468](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/468)) ([a288f73](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a288f73015bd17f398e09d6a30f96e8664e75153))
* keep DCC discovery quiet and contextual ([41596db](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/41596db3a89e82bbb8fc41474e6ea2ad982e725a))
* keep first-task replies separate from DCC verification ([#459](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/459)) ([4a89308](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4a89308b91bb9a56402caaceafe0dca0488bae7e))
* **live-call:** preserve null effort receipt and show effective effort ([#436](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/436)) ([3abf6ac](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3abf6acaab7bc5ca8015bb288e9df9c121150c54))
* **live-call:** preserve voice verification and fail closed on unconfirmed model routing ([ca3ff7b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ca3ff7b4c62df17d0d2559689e343206e94d6a64))
* make tauri build environment reproducible ([fa85f04](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/fa85f04d4bdceab3706d4d4f954ca27a8c31491b))
* **permissions:** verify native readback before showing read-only status ([#446](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/446)) ([63eaefa](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/63eaefa6e5a4f7d3f6f5552e5a19dab0815e4852))
* recover stale client installs and bind session permissions ([9c06def](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9c06def77281204af0f7ac30953b63caad84e9a8))
* refresh model catalogs across runtime switches ([7c6623b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7c6623be11758632942ed5a62aea3f3952eb159c))
* replace composer presets and retain unsent drafts ([#452](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/452)) ([80b4c5c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/80b4c5c89f1c5d91d29a2776ebd3a39b1135ea9f))
* restore redacted failed turn state from run receipts and session cache ([d087093](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d08709393f1f378a420ac95e84e403a009f2fb4e))
* **runtime:** wire first-turn diagnostics into failure cards ([#444](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/444)) ([1168ee9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1168ee9e7dcf198e0b01221c26ca74c1bbf286f7))
* **test:** distinguish native E2E skips from executed release qualification ([#423](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/423)) ([0a3dc99](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0a3dc99b9c992e8b1134989cd5a06dc102f8d12b))
* **ui:** bind session trees to desktop theme tokens ([#471](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/471)) ([18dbe1d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/18dbe1d42e513f8bf68b885e046c82a8ac271f83))
* use captured DCC intent for contextual setup ([4e27670](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4e2767034110d5d9d8e21a59026775ba0fa911e8))
* **workspace:** keep artifact review and feedback scoped ([#460](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/460)) ([329ce42](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/329ce4285ecfa1a349b2683b7e8843e0ad28b177))

## [0.1.20](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.19...v0.1.20) (2026-12-31)


### Features

* expose a read-only agent check before session submission ([e187976](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e1879761f2ae851a2f6f9502efb540d23c28d9f9))
* expose scoped agent session operations and headless verification ([86400b5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/86400b5c046cef8731d0fd1aa8886d585b04c7b9))
* package the agent command and verify interruption-safe session tests ([cbc1880](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cbc1880fc067fec6e15359980a378c0999f9cbe2))
* switch models directly and show confirmed changes in the conversation ([6970d8a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6970d8a5ede5ef046e2944ba1f3b3ace6558e0fb))


### Bug Fixes

* accept matching Codex policy readback on a follow-up ([f8a0e9a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f8a0e9ae5e82317b35b7312b35a9346bfc36bffc))
* add DCC Buddy workbench navigation target ([571addc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/571addc66af7b3dd865cacdf2811e68d11270eb5))
* add DCC Buddy workbench navigation target ([deab1d4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/deab1d4cdb3baf00b6f1216aa24ae280f460f7e5))
* address review findings on assistant switch and session model sync ([e0934aa](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e0934aa4812a7e5503a12ef47b0eabea106d2e7e))
* apply scoped workspace permissions to new local chats ([99970c6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/99970c6c2c82fabd9dc6061e5bb0a6e6dca46d8d))
* **approval:** consume command_execution identity and tighten unidentified card options ([facdbb2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/facdbb26073ff8c1ce52e705ca455f57c45fcd41))
* **approval:** correlate native command receipts and honor canonical continuous preference ([19a2804](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/19a28046d8fa42967c74ceabb88c7184a9d6789c))
* **approval:** preserve receipt-correlated native command identity across UI cards ([a41ba0b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a41ba0bdabd234eb7f82f475726acdba4908f028))
* authorize bound desktop assistant previews ([aa7decf](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/aa7decf35031a9a907dea195da46d8c5fbfa7804))
* bind session approvals and speed up model switching ([a31b955](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a31b9552b9a61e1b1147963820abd75cca73b2e7))
* bind session approvals and speed up model switching ([e838f6b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e838f6bcc0b2958e66fab7491f3a7829a6666883))
* describe typed DCC gateway calls ([7c6ecd3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7c6ecd3b85e0e2e2bf92064e65500b36211c7a26))
* describe typed DCC gateway calls to embedded agents ([b56e5da](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b56e5da063c8011b7617fad11e413aafa2f2a4a8))
* exclude cancelled steps from sidebar error status ([c83c30d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c83c30dde486844d1204f6821be7ca5e32cf43a8))
* guard staged choice handoff and approval cancellation ([42ea62f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/42ea62fa4f8fe8996f7d9facde091b957209cf15))
* guide retries after session permissions change ([a39ab15](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a39ab15253a7297f00e1041d50917a96d4cad511))
* ignore inert exiting controls in ui audit overlap checks ([#390](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/390)) ([2f4a723](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2f4a7232a563eb4ceb29615f6c93cfa507982874))
* keep passive Windows updates free of language prompts ([25bbde4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/25bbde4349da9f8b14f7eda4aef470430b36bf0c))
* keep preview identity helper private ([95235cc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/95235ccdafb95d144b4e8383d4e56545c5926bff))
* negotiate bounded execution for new local chats ([bfe6763](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/bfe6763ca09bb774fa31d37d2521e793fc326d72))
* pin the verified CueMesh release in the desktop ([05e68a1](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/05e68a1dbf2e8fe31328d43017c7a7a9d0c119f2))
* preserve draft ownership and reconcile pending session changes ([782266f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/782266ff95d3f198a68398cf41936bd9e3146df7))
* preserve unassigned drafts across agent switches and session creation ([64e5de7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/64e5de718d0f9663f25ae6d3557030309c2cc596))
* protect turn diagnostics across history and recovery ([852bdb9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/852bdb9693ea13362a0f780690475ac3f661e99e))
* reconcile concurrent session switch fixes with verified model selection ([67ae336](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/67ae336492f7d7b2866ed61cd6c6bfbb7062339f))
* reconcile session receipts and preserve pending inputs ([e1c369c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e1c369c0ff41c26e9fc008635e0e32ca6f57e323))
* recover release publication after failed checks ([#403](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/403)) ([a45ce1e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a45ce1efdbc8dea22e65cbfe41ad0ec895ef5c7e))
* redact raw provider diagnostics in failure details ([6713e90](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6713e903b647805adc8c610da65ec269015cc319))
* require target selection when a DCC process changes ([b2080bf](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b2080bf6fd65b00362df09013d0fea18ce3daa89))
* restore model and effort choices when switching assistants ([e6b42ef](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e6b42efc6062f3a302291d4485afc10d9df00621))
* restore per-session model choices when switching assistants ([68e7621](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/68e7621c3b6264fb7191ef3c0341373a37546a50))
* retain and announce confirmed model changes across late run receipts ([913f6de](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/913f6de12b98baf6c81f7427f9db39f8713acf09))
* route embedded interruption reviews to the verified local desktop ([3545f0a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3545f0a0943ca00e35622814bf624f46cbe93eb3))
* synchronize session model changes and call permission readback ([106bdb2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/106bdb29651ff1caa2c5d55596d639767f4f7cc0))
* use verified CueMesh recovery and diagnostics ([8dab5d3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8dab5d33e03f3fbf2e52394273c1f42e1b79b846))
* validate typed DCC gateway calls against described schema ([f7a40dc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f7a40dc80cd9a8ff1d26087394ce1c80a7ed6db4))
* verify frontend startup and service readiness after upgrades ([6b72ecb](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6b72ecb5d79905b36b6735eb2310a3edc5093075))

## [0.1.19](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.18...v0.1.19) (2026-12-30)


### Features

* add desktop chat text size preference ([#355](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/355)) ([77a8ee5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/77a8ee5cbc98646e54f48c7b72dae940b9d4b524))
* add live video contract controls ([d138020](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d13802064ee9e71ec9baf1d680c67ae7117ef472))
* add live video contract controls ([a77101d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a77101d8b826a2361e6753bedc0b839c0175b413))
* add versioned interface action catalog, appearance preference, and mermaid verification ([e2ee3d2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e2ee3d24bf00ae194cae05f57b74e94bc2b6fb75))
* add versioned interface action catalog, appearance preference, and mermaid verification ([3c22b16](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3c22b169a2ce462a68e83ddd8b54d47b47276a50))
* add versioned interface action catalog, appearance preference, and mermaid verification ([#321](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/321)) ([58daedd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/58daedd2d7a54daa0078d837411d5843fe3ae017))
* bind assistant actions to verified desktop sessions ([dc7d5ca](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/dc7d5caca1639a402c8bfa1705df6b2df305e6df))
* bootstrap pinned vx for managed agent installs ([#322](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/322)) ([dec888d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/dec888db0d6d86662ab972af786c9a97df1b9df2))
* connect adaptive chat and scoped desktop management ([#345](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/345)) ([0fdfaaa](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0fdfaaa60b7fd12ed46401b2f3417e17f4cb999f))
* connect chat layouts, Resource Space and scoped assistant actions ([238a697](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/238a697ecc39af00da19e366c07e69a80c4f9aca))
* connect chat layouts, Resource Space and scoped assistant actions ([04651ff](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/04651ff55eb79d5f0ac0dca662aebfcbb5709583))
* connect customizable chat layouts and scoped workspace actions ([faffd0e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/faffd0e913422c8a39088890a1e69f96e14805f2))
* connect model magpie and tracker controls ([#364](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/364)) ([d896afb](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d896afb9c4946e588f5b4cea7a942b06df4c2d09))
* preserve chat activity and attachments across session replay ([639c4e0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/639c4e098c8160d2f2a69cdfbed89aa09a2981e9))
* preserve chat activity and attachments across session replay ([609a5d6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/609a5d61297f5b8ec35ea29f84d4ff1e9e815f39))
* promote verified beta assets without rebuilding ([7876f86](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7876f8680b8b392ddabbfbb2cec3f8a3cad177f0))
* promote verified beta assets without rebuilding ([cfca050](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cfca05087bcfa3527ea517150505bfd543c0e356))
* scope remote workspace files and command receipts to tasks ([b4070f6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b4070f6c6b6bdc8ae214ba58fc8d212cb46e62da))
* scope remote workspace files and command receipts to tasks ([8b7fa04](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8b7fa041287e56009988f73c1432e15c2dc2ea09))
* unify linked DCC workbench controls and delivery ([57ba469](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/57ba46960389945cf617e3d9ce65770a447e7e74))
* unify linked DCC workbench controls and delivery ([fdee2f4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/fdee2f4bfc3de54d1be80accd90cde4d7da4c27b))
* unify linked DCC workbench controls and delivery ([4955003](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4955003ab945814a70a411997753f4431632aced))


### Bug Fixes

* address feed guard review feedback ([d2b6908](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d2b69083b5bdcc4247549540dc36ea5ba0739d27))
* address HTML preview review findings ([eda167e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/eda167efc4157ecc42fed0d294170305d145c02c))
* address modal scheduling edge cases in chaos runs ([8156b35](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8156b35c4080ab8fc3af93e5355878f2cadd1eb3))
* address PR review findings for action results, theme state, and mermaid verification ([f16b128](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f16b1286771cfaeb776e1a925ec9de74c8dac16e))
* address PR review findings for action results, theme state, and mermaid verification ([903f2e7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/903f2e7c3eb875d1a2cb7f75258d57e354823524))
* align desktop external session capabilities ([9479051](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9479051cbeaa63fe797d7522e0ce487ccd2949e8))
* align desktop federation capabilities ([4353927](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/43539271c98dab3b46fb1c7a2f1ab267feb2b6ec))
* align protected desktop actions and test viewport recovery ([cddff67](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cddff67ce92904bcf26c46bf6644be21c60d5d28))
* align voice controls with the refreshed desktop workspace ([b7ea5f5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b7ea5f5207475a62e58a54c0c525254d34c7f4ee))
* align voice sessions with scoped desktop cleanup ([709da48](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/709da48c9115051360cb9d8f4ca1853bb4c5c5e5))
* **api:** enforce deadline on session metadata lookup ([bcdcc71](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/bcdcc71af6033aeacbb788266611921cb5a8a832))
* apply theme tokens and full-window diagram previews ([7c68ec3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7c68ec32a44e32af3b865f76f36829beff581e93))
* bring the reviewed HTML preview safeguards to main ([d3bf17e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d3bf17e8af84294ca42c143ef893d191b3ffc60f))
* carry validated report URLs and local frame policy onto main ([b99bb7e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b99bb7effccba232a9ac514f1223d0fd6c47944c))
* **chat:** keep last readable progress summary across tool boundaries ([7212288](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/72122882021359598d46a9a2a81658e4a64e9d12))
* **chat:** keep last readable progress summary across tool boundaries ([ec36627](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ec36627874a465cb344344c1d11ab49e33224939))
* **chat:** queue standard session follow-ups instead of cancelling active run ([#349](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/349)) ([5007d54](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5007d546881f8878982828bba82bff3021c43794))
* **chat:** resolve review findings for activity, attachments, replay, and retries ([7e6e373](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7e6e373a5520310589fdd5192a20d46bb35b1c5a))
* check Maya scene and object links when clicked ([fc3dd0e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/fc3dd0e08e5be3a8f204c80bf54e6bf0242aa9dc))
* **ci:** open collapsed sidebar before clicking plugins nav in UI preview recording ([1af57fe](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1af57fe73e19768e03f0ee7a0545bc99a0da63f7))
* **ci:** reserve coverage-guided control clicks in chaos explorer ([6cae5ab](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6cae5ab6c04b46a6a1db0089cf86c39adc2c8ec9))
* clear empty run review errors and guard session meta lookup ([fc8047c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/fc8047ca9fded6bdb6e33d6a0b4fa2b91d27612e))
* correlate surface receipts with verified workspace effects ([f3fe91b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f3fe91bef8f6c43d6f83a059b99313fb4e9b1e86))
* enforce read-only resource previews with the merged service ([e022b03](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e022b03839eb82666c8ab12960b81e832a832bf5))
* expand intermediate image previews in chat ([5faf9fb](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5faf9fb8f1d9cfe5b39d469d5a3c99342faa0692))
* **feed:** stop HTTP 404 retry loop and preserve cache on failure ([#334](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/334)) ([5f4265e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5f4265e110e4b1cbf106b10e3fd63e16d1b9f956))
* fit reference images up to 10 MiB into the CueMesh upload budget ([#357](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/357)) ([42a875f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/42a875f6d23e0d81c301dadadda588ab9e49f46d))
* fit viewport sources without changing the selected host ([cfd2ff9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cfd2ff960960dd6b079a77f2239bbad49d663a6c))
* harden HTML preview routing, decoding, and report fallbacks ([17cf08d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/17cf08d3ca71eb5e9e6e5333ceebb2d76bdc8483))
* **i18n:** localize run review status toast messages ([80355d6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/80355d6c4e4721805a8c043fff1097e047b4a4d4))
* identify DCC approval targets and reject unrelated calls ([43fb7af](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/43fb7af4633b0c755eccc2a6673d097dfbdc23bc))
* isolate local replies and track visible preview state ([f552768](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f552768f75ec87ceb1f3f4f2834f952f179f8847))
* isolate local workbench listeners and review videos inside DCC panels ([5af9669](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5af9669123bde08d302ef3a8a134e776820c944d))
* keep composer mascot clear of live call retry ([#354](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/354)) ([9405969](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9405969aab2b48f07547de2350b093a7bc8d40a7))
* keep header dialogs visible and explain diagram fallbacks ([296f963](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/296f9637d34fb9f758359418e0ed92aa51031892))
* keep preview metadata out of shared desktop state ([44311f8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/44311f829b518bac7a7f8de4be680731b87cd7af))
* keep static report typography in restricted previews ([818969e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/818969ed2bf57fec573cc94119be1b15d0b15fb2))
* keep the workbench stable during navigation and partial replies ([85e2d08](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/85e2d0884b3a6c659275bd712b82923cd45344d5))
* keep workbench navigation responsive during task review ([bad8525](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/bad8525b5d3e39b2ecc41966d2fd08336db099b5))
* log warning when action result delivery exhausts retries ([94b7b9f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/94b7b9f431c3eaa5ec3994e3659d89197037fbe0))
* log warning when action result delivery exhausts retries ([cc935e7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cc935e70465eea4b96846c319c0dd2080816fbe6))
* match inherited fragment pictures against current gallery ([c5d351b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c5d351bc80db922e4c0fa028aa7cbabbfadb9584))
* **media:** preserve frame capture, handle pre-read 403, and fix path edge cases ([cb810a8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cb810a8fd9cb532d16419b5f6a5e43915d447367))
* **media:** preserve raw fallback fragments, reject leading backslash, and restore RichMarkdown coverage ([5341b13](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5341b135eaa1e1ec36785cf14450691df11ce2e2))
* **media:** preserve retry error card, handle decoded # paths, and restore coverage ([306c907](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/306c9071a25fc1c8702b41842db2a731726184ea))
* **media:** resolve relative chat links and probe video error status ([30bb011](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/30bb0118f590bbc231ebd837ef8eb07d7f120ddf))
* **media:** resolve relative media paths and handle side-pane video errors ([c1d99e2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c1d99e214ac3bc4f8c679e2558dcab50fd8463b0))
* **media:** resolve relative media paths and handle side-pane video errors ([d2802b6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d2802b6f106eef0352ea489f836f214593b6ceb5))
* **media:** separate decoded native paths from raw link URIs ([1dfa550](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1dfa550c33f4157338fba1846f76a4a603705576))
* **media:** stream via CueMesh /api/v1/files/stream, prefer worktreePath, and scope external open ([755e177](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/755e177fb54b638275f56e83968eb25dfccbfb82))
* open blocked HTML reports in a local read-only preview ([b5a6d5e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b5a6d5eb81e8c21cbc52f20d2520f03555f92592))
* play approved local media without the legacy file service ([#320](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/320)) ([ebc1b4d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ebc1b4ddfe4df324a8be4f967d1f63ffaa91f117))
* preserve chat attachments when syncing main media routing ([eb9f275](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/eb9f275ad8da660cd011d93a9c9f78d25174c003))
* preserve draft-scoped attachments and verify clipboard writes ([be03e04](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/be03e0460fa82f9e8e70f47a98bae28e533f5e5f))
* preserve feed history when refresh fails ([3d511eb](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3d511eb59b4a61cdd043c11e6fa5d3def4a2fa95))
* preserve original step budget in chaos reproducer command ([#362](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/362)) ([019d53d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/019d53d7a2ac8577a826d4127d8aa11d36efc788))
* preserve retry state after run review and guard media session lookups ([b2601a6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b2601a682786eadcc1787220d46a622192652449))
* preserve streamed turns and verify scoped attachment previews ([b52e73d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b52e73ded3380d4cf1b18d8e7a2d630fe88a15d4))
* preserve unsent drafts across interruption reviews ([2b50856](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2b50856e3942016a28b8280128ae81beef5d637d))
* preserve verified feed results across refresh failures ([40728a2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/40728a24e0f766b2408b3b16c3258632f7f551c9))
* protect Windows updates and clean up isolated previews ([#317](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/317)) ([3d5b8e2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3d5b8e243a94b967896ede6e3afa1acb4775e738))
* read scoped workspace reports without enabling scripts ([f95027f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f95027fa82940cb9bf851aaac6181b1fc790c7c3))
* reconcile voice approvals and media workspace ([d6f5a52](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d6f5a5238f432fc5df6fc86c8ffac35bd2fc939c))
* reconcile voice approvals and media workspace ([a7847da](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a7847da31caf5bb148c2cbe70818576f19b8643f))
* recover blocked HTML previews from local documents ([87514fd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/87514fd82929419e71294e3f3d29b41866ec6da9))
* recover interrupted calls and keep voice options in sync ([3fd535d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3fd535db98277da06373cb6129977e19950621ad))
* recover live calls and reconcile session model changes ([4f994ed](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4f994ed147c2d9511fbf0ccb6e94c51924f1071c))
* recover verified calls and retain dictation across draft assignment ([6e979de](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6e979dea44e204a37838739a98a88fa5b0fb1362))
* reject stylesheet rules targeting html in report presentation ([64cb02e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/64cb02ea7087c1c4fe02f1d6aaa88e003a000752))
* release idle desktop action streams on disconnect ([2db3ec8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2db3ec83538b5e8df6e89ab80caa43f50f2a735e))
* **release:** allow publish-job retry to reconcile an already-public beta ([31a8b45](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/31a8b458e54aa76b1945ef6f4bd295961a87442c))
* **release:** enforce candidate floor on publish and harden recovery paths ([ebb300e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ebb300e36386d375d9390967e9f9fb84f1e56f24))
* report receipts for all callable surface actions and cover bridge/mermaid branches ([af5d4dd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/af5d4dd6d4d9a59c883381dd3b4a696e3d0b78d3))
* report receipts for all callable surface actions and cover bridge/mermaid branches ([55ab9b1](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/55ab9b1ca3f76947d7568dadec871516aa3ab3de))
* require correlated DCC operations on gateway approvals ([6931fac](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6931fac26b3ccb35f133fef286a467870095b81a))
* retain command review identity and mask split output ([5e30dbe](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5e30dbe89aae542d07be6687cb8a5ba2cc41cd84))
* scan formatted image links and preserve inherited fragment media ([8781df4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8781df4f54e355de135a4caf56bad250b339b4f1))
* schedule deterministic modal coverage in chaos runs ([d5199f2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d5199f2809b09dfb002729bd25fa5ac8bda37741))
* schedule deterministic modal coverage in chaos runs ([125f39d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/125f39deb187a43e542012728c6f8649a3eb0ccb))
* scope command reviews and mask split output safely ([0dfc049](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0dfc04996a2bebd39c70dea044322cc22c7d3ce4))
* show expandable image previews in DCC Buddy chat ([e844a54](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e844a54a2d7d12552557582df1d73e31c313449b))
* **store:** preserve runReviewResolved in timeline merge and guard media lookup race ([88f3d4c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/88f3d4cd6ea5be9277b8d2e149a4e1ffab6d83e3))
* tune chat activity typography ([051f7f5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/051f7f5606950399696c882e0040e3bdff732935))
* update cuemesh pin for confirmed Codex stop ([#372](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/372)) ([8c934ab](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8c934abd2047807ab2e75649cbc11c1e51da5440))
* update cuemesh pin for confirmed Codex stop and add regression tests ([9690239](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/969023936c10882ca570484ec344c769f7237443))
* use the revised desktop action bridge in voice sessions ([13957b9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/13957b95f247ea0b246866f028f44aa7551a5f80))
* validate both Gateway and MCP selection receipts against the request ([f09aad0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f09aad04fcc7a880cbd47d8a55efa82f96495071))
* validate time fragments on relative video links ([0fc0d3f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0fc0d3f3b81224e773b3994e95c23859e70cdef5))
* **vendor:** move AttachmentDropZone test out of vendored dir and refresh SOURCE digest ([b4e48c4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b4e48c490626d1869db4d4dd2185dc59c5583c9d))
* verify call ownership and the model used on the next turn ([5c36337](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5c363374cf83e602db3d121e5c0e66de7c93fa89))
* verify deep Maya paths separately from short link inputs ([587138a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/587138a6a752b01fd4b18ca243de86ef61774292))
* verify embedded assistant grants and host identity ([#316](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/316)) ([52913e7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/52913e7d3fec6d614441d5dc11ac74827c0e4891))
* verify local sandbox receipts against execution policy ([4c0b639](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4c0b639b176f92df1e529d4dcf6a4a311d280ea2))
* verify Maya object links at click time without delaying panel startup ([57f1b39](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/57f1b3963754a01bf068f27ac271cef3dd9d6665))
* verify shared diagrams and scoped stream recovery ([601b205](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/601b205a9dfe9ce270be3592c5048abedb4852f9))
* verify surface receipts against linked CueMesh ([d680b8d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d680b8d1d8f94cd2c5c56506f20afa37adc715e4))
* **workbench:** address review findings on worktree root, async drop, and raw transcript copy ([b58557d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b58557d5021d08a7987435b63035043eb384b173))
* yield Desktop windows during CUA actions ([#363](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/363)) ([ec67966](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ec6796699ce98a121c0c20948356b16e0194ece6))


### Performance Improvements

* **chat:** instrument pre-delta latency and show run stage ([b13e776](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b13e7761431041eb0fe739f6d9aa8dfc00df227b))
* **chat:** instrument pre-delta latency and show run stage ([b92a1d8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b92a1d8e8bc37eef6e7943d0a805bb9dc96798af))
* measure Windows viewport delivery and decode costs ([05689da](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/05689da4d1d4604606aa36e319d4831807428225))
* measure Windows viewport delivery and decode costs ([7a1809a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7a1809aa88a3021e579bde7af9d218458221a623))
* **preview:** harden HTML preview sandbox and split Three.js and vendor chunks ([ab40906](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ab40906f3f51aadd612f501c7e867330e6ae61ef))

## [0.1.18](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.17...v0.1.18) (2026-12-27)


### Features

* add isolated runtime deployment pilot and contract audit ([a767e5d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a767e5df7728f63d701cb96db4f17e2a69e67456))
* add isolated runtime deployment pilot and contract audit ([#285](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/285)) ([9136f2a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9136f2a313ae9a5eb8e85cd1ff97534133dfba46)), closes [#287](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/287)
* bind DCC skill choices to the active host and turn ([88e12bf](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/88e12bf9aa1dc5d1093486d341c98ea51f84a31b)), closes [#299](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/299)
* connect scoped follow-ups to the shared DCC Buddy preview ([#234](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/234)) ([7f2d908](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7f2d9086de303f0828bc75719e82eaf64627f57a))
* extract reusable agent-screen package and upgrade live screen monitor ([#272](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/272)) ([50944c7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/50944c7c99d5a16a4d978ec172f6fec662e56fcd))
* launch DCC Buddy Voice from the composer ([c4215c0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c4215c092ecfe3c91cf4fb63189fbc933ccc4b0e))
* launch DCC Buddy Voice from the composer ([718c0ad](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/718c0ad6bf023a1af2f3e807187b0c09c143df69)), closes [#277](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/277)
* **observability:** add structured command receipt parser and UI slice ([c5ba9e6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c5ba9e63e6bf6d78a8333e74acec7d6edf661fe5))
* **observability:** add structured command receipt parser and UI slice ([9a9af35](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9a9af35937679f8a09ed030218033278fca002bf))
* **release:** add offline frozen-candidate promotion dry-run contract ([#291](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/291)) ([58654c4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/58654c4eca61c9f3b2ea98c37cce8ce2259c2386))
* **release:** add team-private Preview and opt-in Beta script contracts ([65cdae5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/65cdae5d1f4e9d88aa12fa5e237bdca37451e042))
* **release:** add team-private Preview and opt-in Beta script contracts ([5d91959](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5d91959f983db9edeb1bdaa9c826e90e807fe47e))
* scope host model selection to one conversation ([#241](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/241)) ([064b42f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/064b42fe3c1dd98eda0f3f49d2885721e9d3e444))
* **sessions:** align external continuation contract and capability matrix ([7032dc6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7032dc6fea6d5c59828492a0b106da47c0380e02))
* **sessions:** align external continuation contract and capability matrix ([8805ba8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8805ba8dfad330ef072bb31f9c32995e9f483dbe))


### Bug Fixes

* **acp:** distinguish idle and approval timeouts in workbench turns ([8c7d8c3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8c7d8c3ea9117381d5787faa57560cea25e54e6d))
* **acp:** use created_at and bound stuck turns with an idle watchdog ([a08c02d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a08c02d0710c6c45ee3f8f514126a581db6cd0bf))
* add recovery guidance when newer user data blocks startup ([30dc95c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/30dc95c6a5a4c168e9bc6807895aa8a0272b1a3e))
* add recovery guidance when newer user data blocks startup ([83f4f37](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/83f4f37d4063b742db84e4ec36e6237df5735caf))
* address review findings and strengthen chaos evidence ([98e6a27](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/98e6a27f593f811a17ecf2e26de991d72b172526))
* align Desktop gateway and bundled server with Core 0.22.6 ([62e86e5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/62e86e5e09e3352f2d48fd50d811c72779af3568))
* **approvals:** identify requested operations in generic permission prompts ([a84ff05](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a84ff054ef216e286c067b33c5cb879684cb6418))
* **approvals:** identify requested operations in generic permission prompts ([a2b048c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a2b048c517c8d2013740527c615db94a2401a1b5))
* **assistant:** project closed failure codes on prompt.failed and run receipts ([9c4b3e8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9c4b3e8c22abb046bca014b418e7eafbebc5d4ad))
* **assistant:** project closed failure codes on prompt.failed and run receipts ([79339d8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/79339d8635b33dd271a212dbf8b8867dea108b7b))
* bind Desktop calls to the selected DCC conversation ([#242](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/242)) ([368850e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/368850e2bfff8839e38004f453c0ee8e132ebfe9))
* **chat:** keep sent message copy button beside read receipt in narrow layouts ([#283](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/283)) ([6cd5b3e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6cd5b3e86d520bc038f84e9d356121300c1ac228))
* close remaining PR review findings ([fcb1636](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/fcb163678edbf3fe6bbbe64e4bf88cf63d7e8b6b))
* close stable promotion reconciliation and CLI contract gaps ([4ceb130](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4ceb1301942dd19e822686bba95d0195d6dcefb0))
* close startup recovery review findings ([a82dbce](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a82dbce7efd7e59f29fc70ba5e84b64ac815887f))
* enforce minimum compatible version in startup recovery ([7fdaf11](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7fdaf115442bdaec5d33e802928c2e5e5ec9d169))
* harden isolated runtime pilot cleanup, restore, probe, and validation ([da2a3b1](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/da2a3b1b78059274ccf5070b9313e9302345364e))
* harden startup recovery floor checks, controls, and zero-write native probe ([4d73350](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4d73350b70cec019781abbc84b9ec7124f380c37))
* harden startup recovery floor checks, controls, and zero-write native probe ([adc99e7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/adc99e7592937ecb7d78aea972ab4452a9c86c4c))
* harden startup recovery probe and partial-write guidance ([80189e1](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/80189e1c9d97805432166aa9a037445c45ec775e))
* keep desktop releases private until all assets are verified ([45a254d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/45a254d4bfca60711efe34624ad6113e8d551dea))
* keep desktop releases private until all assets are verified ([7780d3e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7780d3e26575667edb8013a1cade7f8839279115))
* keep desktop releases private until all assets are verified ([019da59](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/019da5972bc608b921401ed7f2e62e24b1692c1f))
* make startup recovery manifest probe CORS-free and cross-platform ([b0d170a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b0d170a16baa609e6fcf98c2f21bc9d96c031737))
* **migration:** snapshot profile before embedded CueMesh upgrades ([704576f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/704576fa0616834757663ba47efa24196d56ddbe))
* **observability:** reject malformed command receipts and ambiguous exit outcomes ([6d4bfe6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6d4bfe6a9578124b75831b441225dfd46f31590b))
* **permissions:** negotiate CodeBuddy ACP mode from composer selection ([d0b5ed9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d0b5ed9eb940d7057219948f82e786190bbb3907)), closes [#261](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/261)
* reconcile accepted stable promotions after lost responses ([de643f0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/de643f0a0cb9b766bf82486c0dca9ef7ab96d19f))
* recover startup phases and ignore stale buddy status queries ([a123bd5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a123bd5999ea057274f323243194f66c1878113a))
* **release:** address review findings on Beta tags, Preview expiry, and manifest cross-checks ([c050212](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c0502124db8a5b46db3364b86fbd41d35d841234))
* **release:** enforce mandatory preview checks and isolate test assertions ([7359616](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7359616adcfd10981388f796c0d8610e98ed9fc2))
* **release:** reject impossible ISO dates and pin validation time in Preview tests ([6778e1e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6778e1e4d590521a3414b58c71bf5da5b02fabd1))
* **release:** require Preview expires_at and reject duplicate updater targets ([254cba1](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/254cba151d45104cce95d9ce5b1e19bfba7aad37))
* **release:** require simulatedStatus in Preview policy validation ([8984cd6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8984cd6702c33fd2f419e0586fec86feadd39b88))
* **release:** tighten Beta/Preview contract validation and cross-input checks ([cc03cf6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cc03cf61d203c99f510b845534becb60f2303f05))
* render active section and focus ring in localized release notes index ([#251](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/251)) ([dcaa201](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/dcaa2011a2c2bccf7ab8c5cb0e3feda271694463)), closes [#245](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/245)
* report startup phase and verify resident window activation ([0de1562](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0de1562f60061a8100e21f07e40d1ab77928a005))
* resolve the installed SkyDive voice executable ([7698760](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7698760cbf5c6cf858d09b55c15d21fda70e2f74))
* resolve the installed SkyDive voice executable ([4436912](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/44369129f569e48f4ad17ccfc2408972262fcb4a))
* restore main-only files lost in release staging merge ([61a32b1](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/61a32b1f4ead44c8e74674f47e75babd18b38427))
* run startup probe on a Tokio runtime and close recovery guidance gaps ([aff6df7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/aff6df7a7af49b54432624ba83221a71e62ebfcc))
* **sessions:** guard local CLI options, recovery ownership, and idempotent retries ([b894c52](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b894c5253651c44c8a8e674fb13f2ffa5e6f79c9))
* **sessions:** harden continuation guards, replay dedup, cancel flow, and shim unwrapping ([99a0403](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/99a04031cb9ceb6f71b1cd7558eb82e02780d728))
* **sessions:** persist minimal uncertain continuation identity and enforce auth and loopback origin ([d6e97b9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d6e97b9a673c3d774884bcdfe3e9d7feb5c423be))
* **sessions:** resolve clippy lints and harden unmount recovery and turn reuse ([53b75e9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/53b75e979aeb04261235c609412e1c83cfb7f5b1))
* stabilize cross-platform coverage and E2E cleanup ([858b25d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/858b25d4e93e9fa2a063953a790f9ccd45928120))
* sync workspace lock versions in release PRs ([#244](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/244)) ([997065e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/997065ec45f3141f08034256e6201890f24521e6))
* update bundled DCC-CUA to 1.36.1 ([e9d5e5d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e9d5e5dc8ab1d7b136f158533744dd4abe11f56a))
* update bundled DCC-CUA to 1.36.1 ([e790855](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e790855ea53e9b7ac2e998fb658e0ee3dedb5464))
* **workbench:** fix runPolicy test fixture and guard runCapabilities revision ([dd0fc46](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/dd0fc46fee5d2634face1f816aeb26c91dd91ca9))
* **workbench:** gate persistent run policy on server support ([cb81ff6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cb81ff6c20928e9c3fe27effe567cba688bdcf22))
* **workbench:** gate persistent run policy on server support ([d86f19d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d86f19d947da6f06ddf49de26ccc3fb32b8184a3))
* **workbench:** use default i18n import and guard catch reset by revision ([ecd806f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ecd806f5a47791602c7adaae722169a79e8786ca))


### Performance Improvements

* **assistant:** remove redundant post-call resolve in handoff_snapshot ([f17a6ac](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f17a6ac92be432e9b4000445964988d78059ff1e))
* **assistant:** remove redundant post-call resolve in handoff_snapshot ([3fd5b70](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3fd5b70cda9f2365f4ee45dab5ef4e5506f48371))

## [0.1.17](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.16...v0.1.17) (2026-12-23)


### Features

* add Agent column to model picker ([2719abb](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2719abb1c2e6f05f2d2d7b3dd8ffb6b77af4da17))
* add CI UI preview gate with StageCut recording ([eaa67bb](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/eaa67bb017ca0d8c63afdbdb943cb085dc1d8c04))
* add dual-column model and effort picker ([4e64fb9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4e64fb98c41fd4934cf320fba7514510a04c5463))
* add multi-runtime chat routing ([c848dd4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c848dd40770f96cbf74328a436973a566baf7e20))
* integrate reusable agent controls ([5a1e1f0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5a1e1f0e2f3ae3cb7227eb28210753a8294af291))
* refine Bot mode and model picker ([c746c1e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c746c1e895baecb098538733e643bf517e599bbb))
* simplify chat navigation and preserve agent request IDs ([#237](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/237)) ([27afb21](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/27afb2125cecf25f8dabc00d1699a48e222d302c))
* skip current live voice playback locally ([4807627](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4807627313774d260977c62c3c1e5a1dbda7a437))
* skip current live voice playback locally ([2b1baf6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2b1baf6a97a19743e996970fbe55dfa39b543b7a))


### Bug Fixes

* add bundled Magpie web launch and link media previews ([386cabc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/386cabce83435ae6197299db692a30648a599ebb))
* address review findings on Magpie routing, picker a11y, and bot roster ([f428ad4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f428ad4313a7a101eda5aa0fb46a0b3aab343a73))
* address scoped Blender link review findings ([bc5eed4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/bc5eed49aebc34fe1f07769702bca08a703a311a))
* align bundled DCC-CUA with 1.35.0 ([#233](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/233)) ([d0a2f8a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d0a2f8abcc4f34687eb11daa754eb9fad7022ae9))
* align Cargo lock package versions ([70cc65b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/70cc65b1cdb22ba4441be91d840a382fdfbf0b8b))
* align Cargo lock package versions ([54f1193](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/54f119378dad9c39438df3a38bdc8a31566c0158))
* align runtime selection guards and deduplicate composer section ([17f0295](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/17f0295f0d0f119595dcf1674e68837d02685858))
* **ci:** repair UI preview recording navigation and pin resolvable Python patch ([496aa1e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/496aa1ebae9bf30159ef7c769b73c9ee7259c3fe))
* **ci:** satisfy rustfmt check in magpie web probe ([998d370](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/998d370df5514d7fd4499627b35dffe8c2a717f0))
* correct media preview types and declaration order ([d84d4ca](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d84d4cab682a4a0a1f525235e3aef5e340c573dd))
* dedupe exact gateway discovery rows ([#227](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/227)) ([1d5d81a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1d5d81a35515346880ef5a3074d9c0bb750dd742))
* fence Blender link discovery and receipts to the active session ([18e5001](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/18e5001016a127bb250d37b96ad902eb51c90804))
* harden Blender legacy scope routing and MCP session handling ([71504a9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/71504a9ad64c7e7e0e27497504512ebe0cee8f0a))
* harden Magpie lifecycle, media links, and preview recording ([c9ad768](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c9ad768fde3dfd3471079db5beae7027bac61235))
* invoke StageCut from the verified CI path ([be3330d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/be3330d9f97605eb6e0d724ff90492235c09b4fe))
* keep agent model controls active outside CueMesh chat ([b4a0b1e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b4a0b1e09c90ab86f7c582af4e5123e5c7c62ff7))
* keep Blender outliner rows during scoped link refresh ([29284df](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/29284df556b0deabfab669782609905a1df03b04))
* keep Bot mode empty before agent creation ([a2f0840](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a2f08406a9a478224351a733f5feb1668fc4652d))
* make Blender outliner refresh instance-scoped and deduplicate bridge endpoints ([82db08c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/82db08c5e72e0e5f3336ae033450063ed8ba6d3b))
* make model switches session authoritative ([906c8da](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/906c8daa6c5536f36083d481d74fd152742cc999))
* make Muse new chat and session selection actionable ([8c500bc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8c500bc85ba0ea977db036ae6d9431d4581a9cb5))
* normalize external folders and embed Magpie surface ([5be3e03](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5be3e038d1a88183b946f9282228c6d383a45067))
* open collaboration settings on MCP section ([4b0d257](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4b0d25741f189ca8c159e090ec4b6b0ec653931a))
* preserve outliner rows on failed scoped refresh and tighten discovery mocks ([6c552b5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6c552b58d8a4528ea4a5758201b4639a673aea8a))
* rebuild closed Magpie tab and cover reopen routing ([8f5b6ea](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8f5b6ea8c8e7adcebf61682d5e1eba7ed74d2d9a))
* render scoped scene references as inline chat links ([#235](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/235)) ([8f17736](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8f17736b9faf6937e467341f760f86ca4ef5dd6d))
* report failed desktop peer activation ([#229](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/229)) ([8288bf2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8288bf2fbbcb8be96decdbeec898b91818f434b1))
* report source-declared video FPS and reload exact media ([3c08e16](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3c08e16e620c52c93739bc5c10088a067e170b38))
* report source-declared video FPS and reload exact media source ([0fd1707](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0fd17072bbe143397fd560dd47cfffed25f2faf5))
* reset video frame state and disable stepping without declared FPS ([ad6ee6c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ad6ee6c04c84e0e51a051f05f6f762fa959d70ea))
* route Blender chat links through typed host tools ([792bcfa](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/792bcfa2f3feca2c342ef1dfdc2f3f4804e7509d))
* route CueMesh console through authenticated UI ([9690943](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9690943cbd6c511c5cb76a6abe89524f391ec3d9))
* select and frame Blender chat links on the exact instance ([6eaa964](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6eaa964f116f6b78cff8fd34d247925c251afacd))
* select and frame Blender chat links on the exact instance ([4e25916](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4e259162c39981a84d5d96b902a8352ebee8964d))
* update bundled DCC-CUA to 1.34.0 ([#216](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/216)) ([4251d26](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4251d26be584490b545d941cee9dc5f9564259df))
* update embedded CueMesh to 0.14.1 ([185a8ac](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/185a8acad21a4f4f149f17b52eae600334eb84ed))
* update embedded CueMesh to 0.14.1 ([371c412](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/371c41241586898dae24a71f267df7245713c679))
* upgrade embedded CueMesh to 0.14.0 ([#215](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/215)) ([2abd2bc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2abd2bc0f8b2e76aaba55d43b314577e059ac646))
* use native Blender object routing ([a5da364](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a5da364e8f1fb9024477e5551645fe7f55d5da3a))
* verify Blender link ownership and keep legacy scope links working ([c5b4813](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c5b4813ad51a6504a816d9bdc5e4a579eb14f3fe))
* verify StageCut archive from its download directory ([d5f9bd8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d5f9bd8f1d6ff8c523f49d022e941dbdc66f0479))


### Performance Improvements

* raise private display refresh rate ([#208](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/208)) ([58eb2fe](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/58eb2fe6943d870ff3a222e54a2f32f28ee17876))

## [0.1.16](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.15...v0.1.16) (2026-12-21)


### Features

* **acp:** handle session/request_permission and session/cancel ([ed007e3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ed007e311adc293e10ea73f5d6934f86bbab716b))
* **acp:** handle session/request_permission and session/cancel ([a3f3a63](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a3f3a635ce134515d60e8748d231909695c9f029))
* add canonical task receipt adapter ([#191](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/191)) ([16d168d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/16d168dd3ed015ab0008228acbbb111a0c2c2f0e))
* add DCC Buddy demo gates and media workflows ([#194](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/194)) ([d005f0a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d005f0a8f4dc89c467e5e193c47ae04a8f91cbba))
* add isolated first-use agent installation ([#172](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/172)) ([faa92c6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/faa92c68e7f7f8e691e1492400f08a868bc148dc))
* add private X11 showcase capture ([dd9265e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/dd9265eb69242cff8f69b23a781305b552c1e4af))
* unify screen workspace sources ([e272338](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e2723382f91b3f17dbfbffd1a99af1e1dde57acf))


### Bug Fixes

* **acp:** gate test-only run_prompt and tighten cancel/permission ordering ([6679c4f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6679c4fd3018d168e09a3093d75009366fb7a052))
* address private display isolation, routing, and monitor review findings ([7d3dc5b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7d3dc5b6260a431ce6c1ed72b1bfe0541c352256))
* bind Buddy viewport activity to exact DCC hosts ([750293a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/750293ad7d75fe93c669c4d8b748eaf5e1f7b6c4))
* block incompatible model backend dispatch ([0ba76d8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0ba76d8722eb6a82498576b4f49af371eac42bd1))
* **ci:** use current VX toolchain workflow ([#179](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/179)) ([f32fb80](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f32fb80fd6b0774478a378d713d27d4c602837ad))
* embed Magpie and remove AI entry points ([#187](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/187)) ([9cdab49](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9cdab499905826fa670548ca591fee5cc64a43f0))
* focus Muse composer for new drafts ([477d8bd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/477d8bde12cb58348dfbed207623e42eabf74a65))
* harden light theme chaos coverage ([5a5ed8e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5a5ed8ea5ed3f3633b397a5547e610475ee81df1))
* harden X11 showcase bridge, ctypes signatures, and workspace fallback ([cb47f4f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cb47f4ffb07e9f0f5c07789169116902b5855523))
* pin Windows desktop toolchain to MSVC ([1e59d80](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1e59d80bfd6547205c03f0da62e87e4a8c08a33b))
* preserve Windows npm command resolution ([#195](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/195)) ([e21c6e4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e21c6e49da1e2ab9ad123dcde1989cbb420160c7))
* route Blender scene actions through typed tools ([2b360fd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2b360fd365dc5be1d02b6225c4d97bbb6f44ee1b))
* route Blender scene actions through typed tools ([#177](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/177)) ([2b360fd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2b360fd365dc5be1d02b6225c4d97bbb6f44ee1b))
* stabilize media previews and component updates ([23a50e0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/23a50e00037efe4f493727e238d82a45bcdcad33))
* stabilize media previews and component updates ([#205](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/205)) ([23a50e0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/23a50e00037efe4f493727e238d82a45bcdcad33))
* stream component checks and verify updates against published artifacts ([fc6e727](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/fc6e727045b351e74b7168b363590283167786fd))

## [0.1.15](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.14...v0.1.15) (2026-12-20)


### Features

* add contextual home questions and improve chat menus ([1f10d24](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1f10d244640db4f1a7b0ca5952937acf23215a37))
* add responsive memory management to settings ([4636827](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4636827a689ee4e14885961015d629a5b76ca327))
* guide first use with verified assistant discovery ([#125](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/125)) ([c376f65](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c376f65711216fd2dd9f5f07a888704fbf05e104))
* preview models and saved DCC images in Studio ([ed794f6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ed794f66fcf446a590bf8bfdd9906d2ac49c97fc))
* preview models and saved DCC images in Studio ([b6e7b6e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b6e7b6e7b55d25889bb63c87879a2eb74bb8599c))
* restore collaboration navigation and consolidate update reminders ([a431091](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a4310917d3afe8f0dc164da7b36c5c9014b66924))
* search scoped conversations and outputs in the library ([603954d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/603954d3c96d366faf31cbdc3cbb36a6878a1bdc))
* stop the active task without ending a voice call ([ae767b8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ae767b87a173cff0bb9637d91bbec647102fde5b))
* stop the active task without ending a voice call ([60e6059](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/60e605974e2e80e94509c217f8d752e53a07b22c))
* verify the DCC target when negotiating a live call ([ed48956](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ed48956494658834ee9356425e6585f8ceef06bc))
* verify the DCC target when negotiating a live call ([8a15390](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8a153905b6a93d21be149afb9d2491fad5b14409))


### Bug Fixes

* allow desktop stop confirmation to settle ([f6b58c6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f6b58c61b13476937a82e851bdbcceec3ce0f3ee))
* check the previous signed stable release during manifest gaps ([#127](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/127)) ([10d42c3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/10d42c3b86be9da0c91f94123db0d3c562ab7d52))
* distinguish Substance hosts and normalize Gaea identifiers ([a5d31d3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a5d31d39740c7c2ca142981847557747d7fe8322))
* distinguish Substance hosts and normalize Gaea identifiers ([#149](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/149)) ([a5d31d3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a5d31d39740c7c2ca142981847557747d7fe8322))
* distinguish workspace preview tabs by full file path ([#143](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/143)) ([8978ef1](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8978ef123d9f9cc44515b1fae1113c2207bf685b))
* exclude helper windows from targeted DCC viewport lookup ([#157](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/157)) ([caab429](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/caab42945e6d834633cc05293e918a3b070f0feb))
* follow the workbench theme in library and preview surfaces ([#130](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/130)) ([0e0c4c6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0e0c4c6a0f1d61e27fcfb6bc65af175bcb000e78))
* guard shared CueMesh data and serialize sidecar changes ([d157b43](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d157b4398ce19ae800d8cd9d84a12afd36e8c6de))
* harden onboarding and runtime detection ([#186](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/186)) ([413538e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/413538e946736955d89a6632e4dc44d6ce339ca0))
* honor stop requests before the desktop receives a run ID ([4c011fd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4c011fdf4c64e8ee9724b38369ed699be6cd9acc))
* honor stop requests before the desktop receives a run ID ([8381027](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/838102711abc2e9eb05994f6435fa0d3d08847d9))
* ignore stale scene results and keep the conversation target ([#169](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/169)) ([06a2d50](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/06a2d502db58253c27fd73c92cc32c6ca6c756cf))
* include live task interruption in the embedded CueMesh server ([#151](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/151)) ([591ef8a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/591ef8a0ed6319e0cda4f956000f68b4960f9517))
* isolate workspace file searches and attachment actions ([#144](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/144)) ([1cb78fa](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1cb78faed96a55c8b58afadc8740f987f7541b92))
* keep artifact settings scoped to the active CueMesh endpoint ([#147](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/147)) ([0421e8d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0421e8d2b7992d36592f5df60374605b83067af0))
* keep bot credentials out of binding responses and browser caches ([#161](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/161)) ([5f45771](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5f4577198964f5c60c6769669b59ebb8cfd7a622))
* keep conversation sends on the confirmed model and session ([13aafba](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/13aafba32df6296eee65a8b9444910000f5c4cb6))
* keep conversation sends on the confirmed model and session ([37d892f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/37d892f95c04d63153f4e299c380c8388b6e258d))
* keep dictation drafts scoped to the current conversation ([78ce320](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/78ce3208ae14243a858b608fa54845f287e98958))
* keep dictation drafts scoped to the current conversation ([04196da](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/04196daf1071801379c02105404cdf412f754ad2))
* keep narrow settings readable and return to chat ([c5aca26](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c5aca26544f632d1c6c4f0e3d10467c136e1e9a2))
* keep narrow settings readable and return to chat ([#140](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/140)) ([c5aca26](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c5aca26544f632d1c6c4f0e3d10467c136e1e9a2))
* keep provisional voice transcripts out of task dispatch ([#162](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/162)) ([33d6d76](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/33d6d76ed8030ae348e930a1a8e9b3f51f03070a))
* keep queued DCC requests bound to the selected instance ([#138](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/138)) ([70af132](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/70af132a956bc99f3fc7f83af5c98e3699601f63))
* keep voice calls on the confirmed conversation during sidebar switches ([aee2d8c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/aee2d8c2b28e6a9911ec4ab69316b300fdbbd3ac))
* keep voice calls on the confirmed conversation during sidebar switches ([fad85e9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/fad85e9638c28c4949e115433ba1601ddb74f249))
* open matching workspace files before guessing web addresses ([#146](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/146)) ([f964512](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f9645121e80d61d3637dea057fe9d3cb431ce7fe))
* order prereleases correctly and protect the active disk snapshot ([9c202e4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9c202e4315012ca53b1bc7a648f1a3cadb3528d7))
* polish desktop update cards ([#173](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/173)) ([39e5bdc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/39e5bdc7059b7057da9f1323708b1d5a08807677))
* preserve channel and subscription edits during feed delivery ([#164](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/164)) ([90b416d](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/90b416de3ed10d041f40ab405e119504288ea488))
* preserve draft text when dismissing inline suggestions ([81f89f6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/81f89f6f5b46970343a4c5557723920eb3a848a0))
* preserve draft text when dismissing inline suggestions ([abaf2eb](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/abaf2eb694fdca901da720aa88eaef677212bce7))
* preserve memory documents across asynchronous saves ([e3edb62](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e3edb622a347784a0714e7acedc1d1dc0a85f5d6))
* preserve shared recovery guards and lock update destinations ([5ae9b4b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5ae9b4b492eed6f0f8a35837d1f411b28909b3eb))
* protect desktop data across interrupted upgrades and downgrades ([60ccb68](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/60ccb68efd1a0a87958b3a253a109df1016f207e))
* protect desktop data across interrupted upgrades and downgrades ([3fc1a23](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3fc1a230f07ec54a602f887f7589359fcd79d457))
* reconcile interrupted shared upgrades without reusing stale backups ([c03b891](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c03b891330922ea8b177abfd2bd33f6739011096))
* refresh memory snapshots after external updates ([db19a24](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/db19a24f6fb7bfc396cc3458aa9a8d9ed051b372))
* reject changed discovery routes in embedded assistant sessions ([badd5cc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/badd5cc5ad314d1bc8636b7fba0789f8bda0fff1))
* reject changed discovery routes in embedded assistant sessions ([#154](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/154)) ([badd5cc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/badd5cc5ad314d1bc8636b7fba0789f8bda0fff1))
* release disconnected Windows viewport streams when frames stop ([b65fc72](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b65fc72170385853ed744ad57b8c6e562cfce4b4))
* release disconnected Windows viewport streams when frames stop ([1e1792e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1e1792e6a24117206b8306d4317432aada59b6ec))
* render memory usage from partial and legacy receipts ([cef4569](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cef4569c91b1b3dac57878a3e3ba02eb3b561008))
* repair DCC Buddy chat input flows ([#180](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/180)) ([3d004d8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3d004d8b2153dadc0b4c49393d1ccbbdefa518e1))
* restore local DCC setup on current baseline ([#150](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/150)) ([d47efb1](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d47efb175453085fb81bbdf92befaaf1071f4163))
* resume storage migrations before loading the workspace ([#124](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/124)) ([5e5e136](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5e5e136a7834b1385263f794836e1b37f3b7b739))
* retain portable profile ownership and verify recovery data ([2023bf3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2023bf321e9e88cbb25b7ec21a86f2006d142b1e))
* retry deferred upgrades and publish recoverable checkpoints ([5f85303](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5f8530322dbfd9f61f05fc36e2364db26f65677a))
* scope the clipboard path import to Windows ([bd3f50a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/bd3f50a489627ea5c5647fd2b47187297ffe8b8f))
* scope the clipboard path import to Windows ([2dc4b6b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2dc4b6b846b6b28b21a9aa55840c85c0f85de5dc))
* scope the clipboard path import to Windows ([77765f0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/77765f0dd45e880cf9e1a04df63e3496d6e33190))
* secure migration checkpoints and gate portable startup ([f7f4a2f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f7f4a2f87d8a321aa6217802247351816d6db203))
* separate compact workbench controls and label navigation badges ([b83d50a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b83d50aff22c51233ae7f94f8f5adec8a5435ef0))
* separate compact workbench controls and label navigation badges ([cfba57b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cfba57b7583604e0c03802874abd160636120549))
* stop only the displayed subagent run and verify its outcome ([c376f65](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c376f65711216fd2dd9f5f07a888704fbf05e104))
* stop only the displayed subagent run and verify its outcome ([b8cb718](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b8cb7189d9b039adaf506e6200a30a56604f47d5))
* stop only the displayed subagent run and verify its outcome ([#153](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/153)) ([b8cb718](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b8cb7189d9b039adaf506e6200a30a56604f47d5))
* stop the executing subagent instead of a queued follow-up ([#156](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/156)) ([a9f8cbb](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a9f8cbb68cc437b0e94fa20a54f82cc25fdb06d8))
* target the active stop control in desktop e2e ([91b4a59](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/91b4a597c8083b8d4db3da805ead84e5b226224f))
* update CueMesh dependency to 0.13.0 ([#132](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/132)) ([bd92773](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/bd9277323c64efa8ddde226a444d100bcb4a51a6))
* use workbench colors for preview indicators and diffs ([22784c7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/22784c72ac5c3e13704c7f56085f13a57727de3f))
* validate CueMesh run options and retain rejected drafts ([e7f5af8](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/e7f5af857d49e6be3a463f45bb4e1c25e3208366))
* validate CueMesh run options and retain rejected drafts ([06b1d68](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/06b1d68d526c41f1b2ddd9ba736418698fddf051))
* verify bot reply destinations after delayed callbacks ([41d4fff](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/41d4fffcde5367dfa2fe1a12a9d0f42cd96dce3b))
* verify Magpie bindings without reading provider settings ([#152](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/152)) ([b4925c9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b4925c9e6609e76cafe8adac6afe31aad3fc170a))


### Performance Improvements

* back off empty DCC viewport requests ([#137](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/137)) ([75ca3d3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/75ca3d34f422a41d8fd61e20b02ea97e128d55e7))
* hand off Windows viewport frames without copying JPEG buffers ([54a84b5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/54a84b55673aabfb2b4a56409dd34f70e9621537))
* hand off Windows viewport frames without copying JPEG buffers ([a233730](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a233730343471e1f4b862f02cf8d2fbbfec71354))

## [0.1.14](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.13...v0.1.14) (2026-12-19)


### Features

* forward scoped embedded assistant input to an active run ([b449ffa](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b449ffaca40989ecaa6c7c28e67157a370c18a7b))
* forward scoped embedded assistant input to an active run ([0ad5bee](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0ad5bee45766587a2e64b2e9d4715512af72070a))


### Bug Fixes

* flag ambiguous run input responses without inviting replay ([3631119](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/36311197214f41de88c936fdbefc726698ecc95f))
* flag unconfirmed run input after grant loss ([335d835](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/335d8354c0041ef7fb135c37536178b0ed4fdd60))

## [0.1.13](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.12...v0.1.13) (2026-12-19)


### Features

* support background settings navigation and faster startup ([3f11d58](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3f11d58c370ab2eccffe290689d22e89f91d5b77))

## [0.1.12](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.11...v0.1.12) (2026-12-18)


### Features

* **desktop:** guided onboarding & DCC setup, Orca Bots+Projects sidebar, /slash & status card, voice/pet polish, and crash guards ([#109](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/109)) ([cf5e3e7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cf5e3e71512356827e3679151d53e2d48fbc5bd9))
* **desktop:** ship launch P0 wave 1 ([#88](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/88), [#89](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/89), [#91](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/91), [#93](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/93), [#104](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/104)) ([#113](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/113)) ([2b42e51](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2b42e5178899db42733c5c5d57342cbd69fcb46b))
* **handoff:** show durable handoff state for delegated and cross-host tasks ([#105](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/105)) ([#114](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/114)) ([2e9786c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2e9786c74d12e268036f32bc54c7a355bd7060d7))
* **voice:** add local voice bridge sidecar, one-click setup, and offline DCC glossary ([#98](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/98), [#99](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/99)) ([#115](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/115)) ([ee6697a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ee6697a007ee65fed919a087bdb99ae90b91e827))


### Bug Fixes

* **ci:** use Windows System32 bsdtar or Expand-Archive in fetch-sidecars to prevent Git Bash GNU tar failures ([#110](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/110)) ([f6a4503](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f6a450334324074ac510f454de155769aefec4a3))

## [0.1.11](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.10...v0.1.11) (2026-12-17)


### Features

* adopt @auroraview/agent-ui v0.6.0 (progressive feed, extensible link protocol, teaching island & icon-first polish) ([#100](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/100)) ([64e32de](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/64e32dec48b101473e02fbbcf67c75ca6d246771))
* **desktop:** consume @auroraview/agent-ui v0.4.0 for work tracker, deliverables, subagents, voice modality, and studio discovery ([#92](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/92)) ([a70ae07](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a70ae076dc2365b3c61f2d3d6257cf5e6ffa92ae))
* **sessions:** Orca project/sub-agent tree, Studio diagrams, embedded images & split sub-agent view ([#102](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/102)) ([5343f90](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/5343f90a5a3447b95d027bbdb2b7ea9a4c43ce52))
* **ui:** unified 14px Codex/Antigravity typography, calmer AI visual weight, and Settings cross-app sessions tab ([#108](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/108)) ([19c1bca](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/19c1bcae41314835e9f6950a1920ad4af2c1ffac))
* **upgrade:** cross-version jump updater safety & ordered disk/storage migration engine ([#103](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/103)) ([507a1ad](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/507a1ad8d40926ffab88b025a85abadeda49ee08))
* **voice:** add declarative local voice runtime manifest with checksum verification ([2773963](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/27739633ced3a7c755ddc675570f24929775205a))
* **voice:** add declarative local voice runtime manifest with checksum verification ([014646f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/014646f7559e11727c93bf66479650133c2c1175))


### Bug Fixes

* **macos:** sign and notarize release DMGs, add Gatekeeper gate ([681b98a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/681b98abbd3d1c581054e780d54314059cee1699))
* **macos:** sign and notarize release DMGs, add Gatekeeper gate ([#84](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/84)) ([681b98a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/681b98abbd3d1c581054e780d54314059cee1699))
* **sessions,browser:** clean external thread UI, real native bidirectional resume sync, and embedded browser downloads ([#106](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/106)) ([1b7fd70](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1b7fd70c0a6b9d59de68d1fd2e749b7e89af99d2))
* **ui:** viewport-clamped popovers, CJK-safe hyperlink rendering, and clean session titles ([#107](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/107)) ([47f0f9b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/47f0f9b31364d8d9021133639ca326b6402cb6e9))
* use agent run-options despite stale runtime backend override ([46644e3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/46644e3fb57e510c0157ac525bdd8dd577119afa))
* **voice:** pin complete runtime file set and harden installer ([6c83aa6](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6c83aa66291863d4d0bacb5eeea5b06bf06922dd))

## [0.1.10](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.9...v0.1.10) (2026-12-16)


### Features

* **desktop:** add cross-app session federation, @ mentions, customizable sidebar, code review PR hooks, and usage telemetry ([#82](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/82)) ([184f9a5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/184f9a562e489e0aa58e25a06b5282aca1c03a95))

## [0.1.9](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.8...v0.1.9) (2026-12-15)


### Features

* **desktop:** add 60 FPS live DCC viewports, reused swarm overlay, HTML report preview, and AI-native UI audit ([#76](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/76)) ([88e35e0](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/88e35e093efe7ee4063fbacc78f662e9bccfcd6d))
* **desktop:** unify DCC discovery, global gateway worker hierarchy, dcc-cua sync, and canonical @auroraview/agent-ui v0.3.0 ([#79](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/79)) ([5673680](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/56736800fca316a3fbbe9584e46431608249082d))

## [0.1.8](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.7...v0.1.8) (2026-12-13)


### Features

* optimize desktop updater UX, auto-relaunch, installer branding, and agent-ui unification ([#73](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/73)) ([c1a5ae4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/c1a5ae47c4dfe205741ab46cfe4f2bfaf07407e8))

## [0.1.7](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.6...v0.1.7) (2026-12-13)


### Bug Fixes

* **buddy:** address semver precedence and eviction race review feedback ([dc4684c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/dc4684c14320f52d2117c3134e3cf47c84ad02fc))
* **buddy:** align agent-buddy dependency and higher-version eviction ([cc48c6a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/cc48c6a120bab12b341588be173dadecee7845f5))
* **buddy:** pass --no-guardian when Desktop owns sidecar supervision ([158c706](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/158c706739494188040fb5583f357345ba857910))

## [0.1.6](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.5...v0.1.6) (2026-12-13)


### Features

* add Browser settings page with show-full-URL and clear browsing data ([896a27c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/896a27c61316da3fe1ffdda85299eb31430675df))
* add zero-token script automations with event routing ([#62](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/62)) ([8e40736](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8e40736481248e27960120ff87ca66b41a156873))
* integrate DCC Buddy conversation motion and host profiles ([853cb24](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/853cb24c34e6099ce8c5f5af9b418567ebbd2ffe))
* integrate DCC Buddy conversation motion and host profiles ([6edfc25](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6edfc2508f67b7665481cfb58034ef12ba799828))
* unify live DCC Buddy conversations across windows and hosts ([1e2e14b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1e2e14bc158685437354e0b6937ce1bcefd72597))
* unify live DCC Buddy conversations across windows and hosts ([ed7a78f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ed7a78ff3ac43975ad00199e4828b40292d13b92))
* unify shared conversation rendering, image preview, and ten Voxy studio companions while preserving DCC Buddy package identity ([b77b62a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b77b62abb0190dbbbd5b1274cce69d368cd31585))
* unify studio companions and conversation rendering ([#61](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/61)) ([b77b62a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b77b62abb0190dbbbd5b1274cce69d368cd31585))


### Bug Fixes

* preserve stream ownership, history order and tray delivery ([673dc23](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/673dc2341c185a299d1148a0a86d4639e11917eb))
* share the local CueMesh service across DCC Buddy and the CLI ([#68](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/68)) ([b9022c3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b9022c327ba36f7b145ee7c778f4203a54cf5c08))
* store the artwork pin under desktop documentation ([9e8799c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9e8799cf6c9b8808caf1b81f9438bf53adf634d5))
* wait for native browsing-data clear and isolate browser storage ([7a8265a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/7a8265abdef979d3c575f12e77097a91ccb92546))
* wait for native browsing-data clear on macOS and Linux ([a9c1227](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a9c1227ba40cb2957ba4bc099f32e7dfdf7b66c8))

## [0.1.5](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.4...v0.1.5) (2026-12-11)


### Features

* add Computer Control settings with app allow-list and browser extension host registration ([#58](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/58)) ([6949a75](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6949a7519a868d677111cafd6d6b77443106f3a7))
* add multi-NIC LAN ranking and Windows firewall reachability diagnostics ([#56](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/56)) ([5193769](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/51937693a61955fd2596c1ce288c7cfc12637fa0))
* context budget, ISO QR fix, voice threads, thread recall menu, Codex settings, and automated E2E ([#49](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/49)) ([dffe4db](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/dffe4db6cb609f41d140146992d6e03f1c72aae4))
* integrate CueMesh turn admission, session provenance, warm-pool APIs, and thread deep-link chips ([#52](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/52)) ([3944a09](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3944a094ddd57c122374cf85e5ec62309c534a86))
* lifecycle skeletons, rich ref links, silent voice text mode, and proxy model discovery ([#48](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/48)) ([15989d2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/15989d2323bed55ea4c8ce39a813a4b6e9236799))
* live voice calls via CueMesh, dynamic feed, gateway guardian, and i18n ([#45](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/45)) ([4d57b18](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4d57b189378c4d6dce7d7e0c8a065bb043a31f67))
* live voice progress bridge, inline approval cards, and separate voice/execution models ([#53](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/53)) ([9bb18ae](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9bb18aec02a5ee08be68f0541d29ec91422a84ca))
* project context bar, read-only ecosystem importer, and upgraded voice card ([#47](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/47)) ([9048aa7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9048aa74bbcb59c80efcd60d83ef76c843ebb2c6))
* session lifecycle recovery, smooth quantized streaming, and frontend performance gates ([#51](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/51)) ([b669aa5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/b669aa5afef46ee99e65c10c4b1b28792af17084))
* stage verified DCC Assistant bundles in portable previews ([#33](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/33)) ([10d2b6c](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/10d2b6c82d4106df48e2e63babf56a9814c5c94b))
* voice brain model sync, Muse IM read/typing UX, Surface Bridge desktop control, and SSE fix ([#50](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/50)) ([d137b6a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d137b6a97e4b9e1ddb1a6fad74d7f6cca0cf2424))


### Bug Fixes

* contain child process trees on exit and bump cuemesh shutdown fixes ([#54](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/54)) ([6e95479](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6e95479f3ef4cfc3f714edfcbfa6fb3b81066a71))
* preserve feed favorites, gate LAN QR on active listener, and bound diagnostics timeout ([#59](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/59)) ([9b12104](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/9b1210425c45898db423a3de4eabc203ce3f83d7))


### Performance Improvements

* preload workspace on startup, accelerate embedded browser & theme switch, and add DCC/Office agent-ui primitives ([#55](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/55)) ([bacfd97](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/bacfd97260d663014715425a9549b4e9362b8f63))

## [0.1.4](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.3...v0.1.4) (2026-12-09)


### Features

* fix Windows maximize, suppress cmd popups, and add Muse / Grok Bots / Codex+Dots workspace modes ([#37](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/37)) ([48ce5a4](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/48ce5a43569ace865ca2888ce7ded508aa9bcce9))
* preview handwritten localized release notes and separate update checks from installation ([#36](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/36)) ([6296e2e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6296e2e27387556d1d320c922ab10b62b61a66d5))

## [0.1.3](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.2...v0.1.3) (2026-12-08)


### Features

* **desktop:** auto-start embedded CueMesh runtime, bundle dcc-cua, and verify 1-to-1 packaged E2E ([#31](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/31)) ([8f88b81](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8f88b81ab34b034eaf5844b36145cd074b4ae91f))


### Bug Fixes

* **desktop:** boot packaged Tauri release into DCC Buddy workbench and wire native bridge commands ([#29](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/29)) ([a3c805a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a3c805ac4a601290f7b4b139649f580af0e069ef))

## [0.1.2](https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.1...v0.1.2) (2026-12-07)


### Features

* add multi-archetype CueMesh UI kit and team workboard ([#12](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/12)) ([dc09ebd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/dc09ebd616415847e6cd99f4174a573ed61f61c1))
* bootstrap desktop gateway client ([6d891dd](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6d891dd2c42ccf37796df1a3166ab64b8cabf249))
* **branding:** bundle 34 high-definition multi-color official DCC vector logos ([#18](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/18)) ([8e0bf6b](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8e0bf6bb8ff579773cca8cc42120acd02986a8ea))
* **buddy:** integrate dcc-buddy-daemon sidecar, live WS/SSE status stream, DCC Buddy branding, and vx.lock ([#14](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/14)) ([66bcf63](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/66bcf63f9f67b076d57639970c2b6676bf4041fc))
* host gateway, control plane, and marketplace in-process via dcc-mcp-sdk ([#13](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/13)) ([fe22f6e](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/fe22f6ee6bfa790f653e754fee27929a19420d87))
* implement desktop release pipeline ([#1](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/1)) ([4abfbc3](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/4abfbc3c8202bac54584d127666d2791928f7115))
* integrate cross-platform brand assets ([02f8c03](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/02f8c0394c24e10f6866853cf9edeea9534c57d0))
* integrate personal agent workspace with CueMesh chat ([#8](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/8)) ([f472f15](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/f472f15e3be25623ff5d828bbc3f9ded7505cb35))
* **mobile:** add Cloud Relay 4G/5G reverse tunnel UI and /r/&lt;node_id&gt; prefix routing ([#23](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/23)) ([8f38b17](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/8f38b17b60573c5804ce413348f9eb11b7866fe2))
* **mobile:** add single-port mobile HTTP workbench, PlatformAdapter, and Magpie artifact viewer ([#21](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/21)) ([1ad72e5](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/1ad72e52d367e86d0d0296792033cba989ae5d97))
* refine tray quick panel interaction ([6123397](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6123397d16f214d57fe6e08918a7b73e3759fc79))
* **release:** automate 4-platform CI releases, release-please versioning, and client auto-updater ([#24](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/24)) ([3732aaa](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/3732aaace4b44ad8c379724fb09fd45ad8571145))
* upgrade sidecars to v0.22.5/v0.23.4, route mobile/web workbench, and sort multi-version DCC scan ([#26](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/26)) ([d4421a2](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d4421a2cf1df45c17df37f3478c2fbc379410e17))
* **viewport:** add universal 3D model, HDR EXR, and directory asset previewer ([#19](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/19)) ([2067919](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/2067919c4d2db4657d3c039f03cb3a7f4990369c))
* **workbench:** add Personal Agent multi-lane studio workbench and Maya/Blender shared-brain sync ([#20](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/20)) ([0dfdb4a](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/0dfdb4a1e3381cd18bd87d00f6b35f2d3a06156b))


### Bug Fixes

* build and verify signed updater assets for every platform ([#10](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/10)) ([85cafcc](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/85cafcc95047ad0333cf561b1117bbb50e1cab06))
* bundle the official Ubuntu 22.04 sidecars ([6ffb9d9](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/6ffb9d9c091714ce7d521d3c46d0e4b223d6e04b))
* execute bridge installs and smoke test native sidecars ([a11f4b7](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/a11f4b70e9e50462e7a0d458df39e3ace2edc66c))
* normalize release tag versions ([#2](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/2)) ([ed44f81](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/ed44f8138c4c96b4896a25edd223165db54f5b3c))
* use the standalone CLI sidecar for provisioning ([d46402f](https://github.com/dcc-mcp/dcc-mcp-desktop/commit/d46402f7c99094d78a2f941dc97e2372bf86b9d5))

## [0.1.1] - 2026-12-07

### Features

- Multi-platform Tauri v2 desktop control plane (`Windows x64`, `macOS Apple Silicon`, `macOS Intel`, `Linux x64`) with pinned `dcc-mcp-server`, `dccmcp`, and `dcc-buddy-daemon` sidecars.
- CueMesh single-port mobile HTTP workbench, Magpie-compatible interactive artifact viewer (`/mcp` + `/a/:id`), and 4G/5G outbound Cloud Relay reverse WebSocket tunnel.
- Signed in-app client auto-updater supporting Stable (`latest.json`) and Nightly (`latest-nightly.json`) release channels with background silent upgrade and lock-free sidecar shutdown.
