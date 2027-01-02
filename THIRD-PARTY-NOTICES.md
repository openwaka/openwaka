# Third-party notices

Setall includes or adapts the third-party code and assets below. npm dependencies keep the licenses shipped in their packages.

## shadcn/ui

- **Source**: https://github.com/shadcn-ui/ui / https://ui.shadcn.com (base-nova registry)
- **Components Used**: Alert Dialog, Badge, Button, Button Group, Card, Command, Dialog, Dropdown Menu, Hover Card, Input, Input Group, Select, Separator, Sheet, Sidebar, Skeleton, Sonner, Spinner, Switch, Table, Tabs, Textarea, Tooltip (`apps/web/components/ui/`)
- **License**: MIT License
- **Copyright**: Copyright (c) 2023 shadcn

```text
The MIT License (MIT)

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Base UI Primitives (@base-ui/react)

- **Source**: https://github.com/mui/base-ui / https://base-ui.com
- **Package**: `@base-ui/react`
- **Primitives Used**: Accessible primitives behind the components in `apps/web/components/ui/`
- **License**: MIT License
- **Copyright**: Copyright (c) 2020 Material-UI SAS

```text
MIT License

Copyright (c) 2020 Material-UI SAS

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## shadcn-admin

- **Source**: https://github.com/satnaing/shadcn-admin
- **Patterns Adapted**: Admin sidebar layout, responsive navigation drawer, Tasks list & filter layout patterns, Apps catalog & cards layout patterns
- **License**: MIT License
- **Copyright**: Copyright (c) 2024 Sat Naing

```text
The MIT License (MIT)

Copyright (c) 2024 Sat Naing

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Lucide Icons

- **Source**: https://github.com/lucide-icons/lucide
- **Package**: `lucide-react`
- **License**: ISC License
- **Copyright**: Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) 2022-present by Lucide Contributors.

```text
ISC License

Copyright (c) Lucide Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

---

## OpenConnector (OOMOL)

- **Source**: https://github.com/oomol-lab/open-connector
- **Usage**: App connectors run on OOMOL's hosted OpenConnector service, called through [`packages/connector-client`](packages/connector-client) ([Integrations](docs/integrations.md#connectors)). The Integrations page's categorized directory, compact provider cards, category browser with counts and detail preview follow OpenConnector's console.
- **Note**: No OpenConnector code is copied into this repository. Setall implements its components with the Base UI / shadcn primitives above.
- **License**: OpenConnector License, a modified Apache License 2.0, for releases after v1.9.4; Apache License 2.0 for v1.9.4 and earlier
- **Copyright**: Copyright 2026 OOMOL

---

## Brand logos

- The [technology stack illustration](docs/images/technology-stack.svg) includes product marks from [Simple Icons 16.41.0](https://github.com/simple-icons/simple-icons/tree/16.41.0) ([CC0](https://github.com/simple-icons/simple-icons/blob/16.41.0/LICENSE.md)).
- **WhatsApp and Slack**: logo files from OOMOL's integration catalog (`static.oomol.com/logo/third-party/`).
- **Sign in with Apple**: the logo file of [Apple's button service](https://developer.apple.com/documentation/signinwithapplerestapi/configuring-your-webpage-for-sign-in-with-apple) (`appleid.cdn-apple.com/appleid/button/logo`), unchanged, on the sign-in buttons of the website and the native client only.
- **Telegram**: Telegram's own logo (`telegram.org/img/t_logo.svg`).
- **README diagrams** in `docs/media/app-integrations*.svg` and `docs/media/data-sources*.svg` use logos from the integration and data catalogs, product marketing assets and the Apollo website. The Discord invitation uses the same mark as the website navigation, and the Vercel deploy button in `docs/media/deploy-vercel*.svg` uses the Vercel triangle mark to name the deploy target.
- **Integration logos** in `apps/web/public/brands/integrations/`: the icons from OOMOL's integration catalog.
- **Usage**: identify chat apps and integrations in the console, on the homepage, on the early access form and in the README (`apps/web/components/brand-icons.tsx`, `apps/web/public/brands/`, `docs/media/chat-apps.svg`, and the homepage demo recorded in `docs/images/demo.webp`).
- **Trademarks**: the logos are trademarks of their owners. They are used only to refer to these products, without implying endorsement.

---

## Newsreader Italic

Copyright 2020 The Newsreader Project Authors (http://github.com/productiontype/Newsreader)

The letters of Setall's mark and name are outlines from Newsreader Italic (SIL Open Font License 1.1), partly modified. The line under them is not part of the font. These files carry the letters:

- **Web app**: `apps/web/components/waka-mark.tsx`, `apps/web/components/setall-logo.tsx`, `apps/web/app/icon.svg`, `apps/web/app/favicon.ico`, `apps/web/app/apple-icon.png`, `apps/web/public/brands/setall-mark.svg`, `apps/web/public/brands/waka-avatar.png`, `apps/web/public/email/waka-mark.png`, `apps/web/lib/teams-icons.ts`
- **Pictures that show the mark or the wordmark**: the share cards in `apps/web/public/og/`, and the diagrams and screenshots in `docs/images/` and `docs/media/`
- **Homepage slogan**: `apps/web/public/editorial/fonts/newsreader-slogan.woff2`, a font file cut down to the letters of the slogan
- **Native client**, in `apps/client/assets/`: `brand/at.svg`, `brand/at-small.svg`, `brand/name.svg`, `Setall.icon/Assets/at.svg`, `icon-windows.svg`, `icon-android.svg`, `icon-android-mono.svg`, `tray.svg`

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL

-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
