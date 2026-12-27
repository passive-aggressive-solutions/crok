# Link Cubby

Link Cubby is a personal cabinet of shortcuts. After you sign in, it is available on any page. Right-click and choose **Open Link Cubby**, or press **Alt+C**.

Each drawer holds links to pages, records, and addresses you can already open. A link is a title, an address, and a kind. It is not a copy of the page. Saving a link does not grant access. When you open one, CROK checks permission the same way it does if you opened that page yourself. An outside address opens in a new tab without sharing this tab's access.

## Everyday use

- Keep the record you are editing, a weekly report, and a supplier page in separate drawers.
- Right-click the page you are on and choose **Add this page to Link Cubby**.
- Where a list already has its own right-click menu, those same two commands are on that menu.
- The cabinet starts with one empty drawer named Links. Nothing is stored until you add a link.
- Pick **Walnut** or **Carbon** in My settings, on the Workspace tab. The name is on the control. You can also switch the finish from the cabinet header.
- Turn **Right-click menu** off on that same tab if you want the browser's menu. **Alt+C** still opens the cabinet.
- Shift+right-click keeps the browser menu. A right-click in a text field keeps it too.

## When you lose access

A link to an estimate, a proposal, or a CROK screen is checked again every time the cabinet opens and every time you open the link. If your role can no longer open it, the link stays in its drawer so you can remove it. It shows the words **No access** (your role cannot open it) or **Removed** (it is gone), a dashed edge, and no title or address. The drawer count on the front only counts links you can open. Web and mail links are not checked.

## Addresses that can be saved

- A normal web address, `http` or `https`.
- An email address, `mailto`.
- A path inside CROK that starts with a single `/`.

Other addresses are refused, including `javascript:`, `data:`, and an address that starts with `//`.

A cabinet holds 12 drawers. A drawer holds 40 links.

## If the picture is plain

The cabinet is drawn with CSS 3D. When the browser cannot do that, or when the system asks for less transparency, the blurred glass turns off and the cabinet stays usable. Software rendering uses a lighter glass. If you asked the system to reduce motion, drawers change state immediately instead of sliding.

Open and closed are the drawer position and the button state, not a color. The finish is named Walnut or Carbon.
