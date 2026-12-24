# Flock portal: setup guide

The Flock portal has two parts:

- **Ambassador portal**: `https://birdboostinc.com/portal/`. Ambassadors type their access code to see tasks, events, the preview store (in 3D) and the WhatsApp group.
- **Admin page**: `https://birdboostinc.com/portal/admin/`. The Birdboost team logs in with an email and password to manage everything.

The pages are hosted on GitHub Pages, like the application page. The data (ambassadors, codes, tasks, events, merch, sales) is stored in **Supabase**, a free online database. You set it up once. It takes about 15 minutes.

---

## Step 1. Make a free Supabase project

1. Go to **supabase.com** and press **Start your project**. Sign up with the Birdboost email or GitHub account.
2. Press **New project**.
   - **Name:** `birdboost-flock`
   - **Database password:** press **Generate a password**, then save it somewhere safe. You rarely need it, but don't lose it.
   - **Region:** pick the one closest to Zimbabwe that's on the list. An EU region is fine.
   - **Plan:** Free.
3. Press **Create new project** and wait a minute or two while it sets up.

## Step 2. Create the database

1. In your Supabase project, click **SQL Editor** in the left menu, then **New query**.
2. Open `portal-setup/database.sql` in the GitHub repository. Press the **Copy raw file** button (two overlapping squares, top right of the file).
3. Paste it into the Supabase query box.
4. Find the line that says `>>> CHANGE ME`. Just below it, replace `CHANGE-ME@example.com` with the email **you** will use to log in to the admin page. Keep the quote marks.
5. Press **Run**. At the bottom you should see **Birdboost portal database is ready**.
   If Supabase asks you to confirm because the query changes security settings, press to run it anyway. That's expected.

## Step 3. Create your admin login

1. In Supabase, click **Authentication** in the left menu, then **Users**.
2. Press **Add user**, then **Create new user**.
3. Type the **same email** you put in Step 2, and a password you'll remember. Tick **Auto Confirm User**. Press **Create user**.
4. So that strangers can't make logins: go to **Authentication**, then **Sign In / Providers** (on some screens it's **Providers** or **Settings**). Turn **off** "Allow new users to sign up", then press **Save**.
   This is extra safety. Even with sign-ups on, only emails on your admin list can open the admin page.

## Step 4. Connect the website to Supabase

1. In Supabase, open **Project Settings** (the gear icon), then **Data API** or **API Keys**.
2. Copy two things:
   - **Project URL**, which looks like `https://abcdefgh.supabase.co`
   - the **anon public** key, which is a long text starting with `eyJ`. On newer screens it's called the **publishable** key and starts with `sb_publishable_`.
   **Don't** copy the `service_role` or **secret** key. That one must never go on the website.
3. Either send those two values to Claude in the project thread and Claude puts them in, or do it yourself:
   1. On GitHub, open the `birdboostinc.com` repository, then the `portal` folder, then `config.js`.
   2. Press the **pencil** icon to edit.
   3. Replace `PASTE_PROJECT_URL_HERE` with your Project URL, and `PASTE_ANON_KEY_HERE` with the key. Keep the quote marks.
   4. Press **Commit changes**, then **Commit changes** again.
4. Wait about 2 minutes for GitHub to update the site.

## Step 5. Log in and set up

1. Open `https://birdboostinc.com/portal/admin/` and log in with the email and password from Step 3.
2. Go to **Settings**:
   - Paste the **WhatsApp group invite link**. In WhatsApp, open the group, tap its name, tap **Invite via link**, then **Copy link**.
   - Write a short welcome message for ambassadors if you want one.
   - To add other admins, put their email in **Admins**, then create a login for that same email in Supabase (Step 3).
3. Go to **Preview store** and add your unreleased pieces. For the 3D view, upload a **front photo** and a **back photo** of each piece, taken straight on, on a plain background. Ambassadors can then drag to spin it round. If you ever get a 3D model file (`.glb`), upload it too and it replaces the photo version.

---

## Everyday use

### Add an ambassador
1. Go to **Ambassadors** and press **+ Add ambassador**.
2. Fill in their name and WhatsApp number.
3. The page suggests one access code, like `GrumpyPigeon0397`. Press **↻ Shuffle** for a different one, as many times as you like. When you like it, press **✓ Use this code**. Nothing is saved until you do.
4. Press **Create account**.

You then get their **access code**, for logging in, and their **store code** (like `BBTANAKA482`), for sales. Press **Send on WhatsApp** to send them a ready-made welcome message, or **Copy message** to paste it anywhere. Access codes work in any mix of capitals.

### Switch an account off or on
In the **Ambassadors** list, each person shows **🟢 Active** or **🔴 Inactive**.
- **Deactivate** blocks them from the portal straight away, even if they're already logged in or still have their code. Nothing is deleted: their code, tasks, events and sales all stay.
- **Activate** lets them back in with the same code.

### Change someone's code
Press **Change code** next to their name. The page shows their current code and warns you that it's being replaced. Shuffle until you like the new one, then press **✓ Use this code** and confirm. The old code stops working straight away. If you press **Cancel**, nothing changes.

### More code options
Press **Manage** next to their name, then:
- **Revoke code** switches off just the code. **Switch code back on** undoes that.
- **Renew** adds 30 days, 90 days or 1 year, or sets the code to never expire.

### Tasks
**Tasks**, then fill in the form and press **Post to all ambassadors**. Ambassadors press **Mark done** and can add a link to their post. You see who has done it, with links to their posts.

### Events
**Events**, then **+ Post an event**, then write the brief. Ambassadors can read it and apply. In **Team and applicants**, set each person to:
- **Suggest them**: they see "You're invited" and can press "I'm in".
- **On the team**: confirmed.
- **Declined**: not this time.

Untick "Open for applications" to hide an event from ambassadors who aren't involved.

### Sales with store codes
When someone buys a piece with an ambassador's store code, go to **Sales**, then **Record a sale**. Type the code and the page shows whose it is. The leaderboard counts pieces and money per ambassador. Ambassadors see how many pieces they've sold on their home page. **Download CSV** gives you a spreadsheet.

### Pre-orders
Ambassadors can pre-order pieces marked **Pre-order open**. You see the requests under **Preview store**, then **Pre-orders**. Change each one to **confirmed** or **cancelled**, and the ambassador sees the update.

---

## The Nest (the shop on the website)

The website has a shop called **the Nest** at `birdboostinc.com/nest/`. Customers pick a piece, a size and how many, then place their order on the website with their name, phone number, city, and delivery or collection. **Nobody pays on the website.** They see an order reference like `BB-F6370` and the message that Birdboost will contact them. You then contact them to confirm stock, delivery and payment.

### Where orders arrive

Every order arrives in two places, so none get lost:

1. **The admin page, under Shop orders**, once you've done the one-time step below.
2. **An email** from Formspree, to the same inbox that gets ambassador applications, with the subject "New Birdboost order BB-…". If the database can't be reached for any reason, this email is how the order still gets to you. (Formspree's free plan allows 50 submissions a month across applications and orders. If you get more than that, upgrade the Formspree plan.)

If both fail (for example the customer has no signal), the customer is told it didn't go through and can tap **Try again**. Their details are kept.

### One-time step: save orders in the admin page (about 2 minutes)

1. In Supabase, open **SQL Editor**, then **New query**.
2. Open `portal-setup/update-04-orders.sql`, copy all of it, paste it in, and press **Run**. It's safe to run again. It already includes update 3, so you don't need to run update 3 separately.
3. Refresh the admin page. You now have a **Shop orders** tab, and each piece under **Preview store** has a **Sell in the Nest** tick box, a category and a colour.

Until you tick **Sell in the Nest** on any piece, the Nest shows the three Righteous tees from the file `assets/catalog.js` ($15 each). Orders for them are still saved in Shop orders. To change a price there, open that file on GitHub, press the pencil, and change `price: 15`. As soon as one piece is ticked in the admin page, the Nest shows your admin pieces instead.

### Orders don't show up in the admin page?

If an order arrives by email but not under **Shop orders**, the order email will say "saved_in_admin: no" and why. Usually it means the database is missing an update. Run `portal-setup/fix-shop-orders.sql` in the Supabase SQL Editor (it's safe to run again). It contains updates 4 and 5 plus the basics they need from updates 1 and 2.

### Photos from more angles, and 3D models

Each piece can show its front, its back, a 360° turntable and a real 3D model that customers spin and zoom. Customers can always pinch or tap **Zoom** to look closely.

* **Back photo:** in the admin page, edit the piece and upload a back photo. For the built-in tees, put the photo in `assets/img/` and add `back: "assets/img/your-photo.jpg",` to the piece in `assets/catalog.js`.
* **3D model:** you need a `.glb` file of the garment. A designer can export one from CLO 3D or Marvelous Designer, or a 3D scanning app can make one from the real tee. In the admin page, edit the piece and upload the .glb file as its 3D model. For the built-in tees, upload the file to `assets/models/` and add `model: "assets/models/your-file.glb",` to the piece in `assets/catalog.js`. A 3D button then appears on that piece.

### Shop orders

Every order sent from the Nest shows up under **Shop orders**, with a reference like `BB-F6370`, the customer's phone number, a green **WhatsApp** button (it opens a chat with them with their order typed in and blanks for them to fill in; change the wording with **Edit WhatsApp message**), their area or address, and the ambassador code they used.

Move each order along: **New**, **Confirmed**, **Paid**, **Sent or collected**, or **Cancelled**. When an order with an ambassador's code is paid, press **Add to sales**. The ambassador then sees it on their dashboard and on the leaderboard.

### Ambassador links, discount and commission

* Every ambassador can copy their **Nest link** from their dashboard. It looks like `birdboostinc.com/nest/?code=BIGBIRD7`. Anyone who opens it has that code filled in at checkout.
* Under **Settings** you can set a **discount %** for customers who use an ambassador code. Leave it empty to agree the discount with the customer yourself.
* Under **Settings** you can set a **commission per piece**. Ambassadors then see what they've earned on their dashboard, worked out from the sales you record.

### Taking real card or mobile money payments later

To take payment on the website itself you need a payment provider account in Birdboost's name. For Zimbabwe, Paynow (EcoCash, OneMoney and cards) is the usual choice; Stripe or PayPal work for cards from abroad. The provider then needs a small piece of server code to confirm payments safely, which this site can't do on its own. Until then, contacting the customer to arrange payment is the honest way to do it.

## The Flock and the community (update 5)

This switches on everything from the redesign: ambassador profiles, campaigns, photo posts, applications in the admin page, Seen in the Flock on the website, public event pages, and measurements for Find my size. Until it's run, the website and portal keep working as before and simply show "coming soon" empty spaces.

### One-time step (about 2 minutes)

1. In Supabase, open **SQL Editor** and press **New query**.
2. Open `portal-setup/update-05-community.sql`, copy all of it, paste it in, and press **Run**. It's safe to run again. Run update 4 first if you haven't.
3. Refresh the admin page. You'll see three new tabs: **Applications**, **Content** and **Campaigns**.

### Applications

Everyone who applies on the website now appears under **Applications** (you still get the email too). Press **Approve** and the "Add ambassador" form opens with their details filled in. **Shortlist** and **Decline** keep the list tidy. Applications sent before update 5 only exist in your email.

### Content: what shows on the website

Ambassadors post from the **Post** button in their portal. Customers post from **Share your fit** on the website. Everything lands under **Content → Waiting for review**, and nothing appears anywhere until you choose:

* **Approve**: shown in Seen in the Flock and on the page of the piece they're wearing.
* **Feature**: shown first.
* **Keep private**: kept, never shown.
* **Don't use**: hidden.

Customers' contact details are only ever visible to you.

### Ambassador profiles on the website

Ambassadors fill in their photo, bio and style under **Me** in the portal. They only appear on the website (in "The people" on the home page, and "Worn by our ambassadors" on piece pages) if they tick **Show me on the Birdboost website**. You can hide anyone from their **Manage** window.

### Campaigns

Under **Campaigns**, write a short brief, a hashtag and dates, then press **Who's in it** to add ambassadors. They see it on their home page, can post for it, and mark it finished.

### Pieces given

In an ambassador's **Manage** window, record the pieces you've given them. They see the list in their portal.

### Events on the website

Edit an event and tick **Show on the website's Events page**. Add a cover photo, and after the day, a few lines of recap. Photos approved under Content that were posted for that event appear on its page.

### Measurements for Find my size

Edit a piece in **Preview store** and fill in **Measurements in cm, laid flat**, one size per line: size, chest (armpit to armpit), length. For example:

```
S 51 70
M 54 72
L 57 74
```

Find my size then uses that piece's real measurements. Without them it uses a general unisex guide and says so. The **Link name** (for example `righteous-green`) should match the piece's web address.

### Campaign photos on the home page

Real photos of people wearing Birdboost go in `assets/img/campaign/` and are listed in `assets/campaign.js` (there's an example inside the file). Until then the home page uses the product photos.

## Lock-screen notifications (update 6)

Ambassadors can get Birdboost notifications on their phone, even when it's locked, like a WhatsApp message. Admins have their own (see update 16 below).

**What they're told about**

* A new task, and the day before it's due (or on the day, if it's due sooner)
* A new event, being invited to one or put on the team, and the day before an event they're going to (or applied for)
* An open event that's 3 days away when they haven't applied yet
* New merch in the preview store (about 5 minutes after you add it, so the photo is in the notification)
* Being added to a campaign

Nobody gets the same notification twice. Reminders only go out between 07:00 and 21:00 Harare time. Ambassadors whose account is inactive or whose code is revoked or expired get nothing.

**How it works on phones**

* **Android:** in Chrome, the ambassador opens the portal, goes to **Me** and taps **Turn on notifications**, then **Allow**. That's it.
* **iPhone:** Apple only allows this for websites added to the home screen, and the iPhone needs iOS 16.4 or newer. The portal shows them the steps: in Safari, tap **Share**, then **Add to Home Screen**, open **The Flock** from the home screen, log in, then **Me**, **Turn on notifications**, **Allow**. The portal then works like an app with the Birdboost icon.
* Each phone is switched on separately. Logging out switches that phone off. **Turn off** under **Me** stops them on that phone.

### One-time setup (about 10 minutes)

**Step 1: the database.** In Supabase, open **SQL Editor**, press **New query**, paste all of `portal-setup/update-06-notifications.sql`, and press **Run**. It's safe to run again. Run update 5 first if you haven't.

**Step 2: the sender.** This is a small program that lives in your Supabase project and delivers the notifications.

1. In Supabase, click **Edge Functions** in the left menu.
2. Press **Deploy a new function**, then choose **Via Editor**.
3. Delete the example code in the editor. Open `portal-setup/notify-function.ts` on GitHub, press the **copy** button (two squares, top right of the file), and paste it into the editor.
4. At the bottom, change the function name to exactly `notify`, then press **Deploy function**. Wait until it says it's deployed.
5. Still on the notify function, open its **Details** (or **Settings**) tab. Find the switch called **Verify JWT** (it may say **Enforce JWT verification**), switch it **off**, and press **Save**. The sender checks who is asking by itself, so this is safe.

You don't need to paste any keys or passwords anywhere.

**Step 3: switch on.** Open the admin page, go to **Settings**, and press **Switch on notifications** in the Lock-screen notifications box. Then press **Check the setup**. It should say "Everything is connected." If it doesn't, it tells you which step to look at.

**Step 4: tell the Flock.** Ask ambassadors to open the portal and tap **Turn on notifications** (on Home or under Me). Once one has, choose their name in Settings and press **Send a test**. It should appear on their phone within a few seconds.

### If something isn't working

* **"Check the setup" says the function isn't there:** redo step 2 and make sure the name is exactly `notify`.
* **It says Verify JWT is still on:** redo step 2, point 5.
* **One ambassador gets nothing:** on iPhone, check they opened the Flock from the home screen icon (not Safari) when they switched it on, and that **Settings, Notifications, The Flock** is allowed. On Android, check Chrome is allowed to show notifications. Then ask them to tap **Turn off** and **Turn on notifications** again, and send a test.
* **Nobody gets anything any more:** in Settings, open **Problems?** and press **Make new keys**. Every ambassador then needs to tap **Turn on notifications** again.

## Broadcast a message (update 17)

A message that moves across the top of every ambassador's portal for 1 to 7 days. In the admin page: **Broadcast**, type it, choose how long, **Post**. One shows at a time, and **Take it down** ends it early. The optional “Join WhatsApp” button uses the group link in **Settings**.

**The database.** In Supabase, open **SQL Editor**, press **New query**, paste all of `portal-setup/update-17-broadcast.sql`, and press **Run**. You should see **Broadcast is ready**. It's safe to run again. Until it has run, the Broadcast page stays hidden.

## Notifications for admins (update 16)

Admins can get a notification on their own phone for every new shop order, and for new messages in chat groups they belong to or sent to them privately. It says who wrote, never what they said, because the chat is encrypted.

**The database.** In Supabase, open **SQL Editor**, press **New query**, paste all of `portal-setup/update-16-admin-notifications.sql`, and press **Run**. You should see **Admin notifications are ready**. It's safe to run again. Run updates 6 and 15 first. The notify function doesn't change. If you ever run update 6 or 15 again, run update 16 again after it.

**On each phone.**

* **Android:** open the admin page in Chrome, log in, and on **Overview** tap **Turn on**, then **Allow**.
* **iPhone (iOS 16.4 or newer):** open the admin page in Safari, tap **Share**, **Add to Home Screen**, **Add**. Open **BB Admin** from the home screen, log in, then tap **Turn on** and **Allow**.
* To test it, open **Settings** and press **Send me a test** under **Notifications for you**.

Orders arrive within seconds. Chat messages arrive within about 20 seconds, unless you've already read them. Logging out turns notifications off on that phone. A login that simply runs out doesn't. Someone removed as an admin stops getting them straight away.

## Forgotten admin password

The admin login page has a **Forgot password?** button. It emails a link that opens the admin page and asks for a new password. If two-step login is on, the 6-digit code from your phone is needed too.

**One-time setting:** in Supabase, open **Authentication**, then **URL Configuration**. Set **Site URL** to `https://birdboostinc.com/portal/admin/` and press **Save changes**. Without this the link in the email opens a page that doesn't exist.

Supabase's built-in email only sends to people who are members of the Supabase organisation, and only a few emails an hour. To let every admin reset their own password, add your own email sender under **Authentication**, **Emails**, **SMTP Settings**.

## Good to know

- **Free plan limits.** Supabase's free plan is plenty for this. If nobody uses the portal for 7 days, Supabase pauses the project. If that happens, log in to supabase.com and press **Restore project**. Nothing is lost.
- **Photos.** Keep merch photos under about 2 MB each. Phone photos are fine. The free plan holds 1 GB.
- **Privacy.** Only people with a working code see the preview store. A photo link copied out of the portal will still open for anyone who has it, so ask ambassadors not to share screenshots or links before a drop.
- **Ambassadors stay logged in** on their phone until they press Log out, or until you revoke or replace their code.
- **Times** are shown in Harare time.

---

## Early Birds (the customer list) and tracking links

Early Birds is the free customer list. Anyone can join on the website (home page and the Nest) with their email. They get first access to drops, a personal welcome code for their first order, and a button to join the Birdboost WhatsApp Channel. It is separate from the Flock: ambassadors are not on it.

**Step 1: the database.** In Supabase, open **SQL Editor**, press **New query**, paste all of `portal-setup/update-08-early-birds.sql`, and press **Run**. You should see **Early Birds is ready**. It's safe to run again.

**Step 2: the settings.** In the admin page open **Settings**:
- **Early Birds: WhatsApp Channel link**: paste your channel link. Leave empty to hide the button.
- **Early Birds welcome discount (%)**: 10 to start. Leave empty for no discount.

**Tracking links.** In the admin page open **Early Birds**, then **Tracking links**:
- Each ambassador has a link like `https://birdboostinc.com/?code=THEIRCODE`. People who arrive on it are credited to that ambassador when they join Early Birds or order, even if they pay with their welcome code.
- For ads, type a name (like `tiktok-countdown`) and press **Make link**. Sign-ups and orders from that link show the ad's name.
- **Where they came from** counts the Early Birds and shop orders for each link.

Until step 1 is done, sign-ups still arrive by email (Formspree), without a welcome code.

---

## Commission (update 9)

**Step 1: the database.** In Supabase, open **SQL Editor**, press **New query**, paste all of `portal-setup/update-09-commission.sql`, and press **Run**. You should see **Commission is ready**. It's safe to run again.

**Step 2: the amount.** In the admin page open **Settings** and fill in **Ambassador commission per piece sold** (in US dollars), then save.

- Every sale you record (under **Sales**, or **Add to sales** on a shop order) earns that amount per piece for the ambassador whose store code was used. If you change the amount later, older sales keep what they earned.
- **Commission** in the admin menu shows each ambassador's earned, paid and owed. When you pay someone, press **Mark as paid**. It fills in the full amount owed; change it if you paid part. Add how you paid (EcoCash, cash...) if you like.
- Paid the wrong amount? Delete it under **Payments you've made** and record it again.
- The Overview page tells you when commission is owed.

---

## Commission as a % of each sale (update 14)

**Step 1: the database.** In Supabase, open **SQL Editor**, press **New query**, paste all of `portal-setup/update-14-percent-commission.sql`, and press **Run**. You should see **Percentage commission is ready**. It's safe to run again. Run update 9 first if you haven't.

**Step 2: the %.** In the admin page open **Settings** and fill in **Ambassador commission (% of each sale)**, for example 10, then save.

- Every sale with an ambassador's store code earns them that % of the sale's **Total amount**. Shop orders added with **Add to sales** use the amount the customer paid after their discount.
- To give one ambassador a different %, open them under **Ambassadors**, type their % in the **Commission** box and press **Save %**. Empty the box to put them back on the default.
- Changing a % only affects new sales. Sales already recorded keep what they earned.
- When a % is set, **Total amount** is required when you record a sale, because the commission is worked out from it.
- The % replaces commission per piece completely. Running the update switches per piece off. Sales recorded with the old per-piece amount are worked out again as a % once you set it.
- Ambassadors see their %, what they've earned, what's been paid to them and what's still to come, on their portal home page.

---

## Detailed tasks and campaigns, with progress (update 10)

**Step 1: the database.** In Supabase, open **SQL Editor**, press **New query**, paste all of `portal-setup/update-10-task-detail.sql`, and press **Run**. You should see **Detailed tasks and campaigns are ready**. It's safe to run again.

- When you post or edit a task or campaign you can now add **Steps** (one per line), a **Reward**, **What to send back**, and a photo (tasks) or a link (campaigns).
- Ambassadors tap a task or campaign to open it, press **Start**, tick off the steps as they go, and mark it done.
- In the admin page each task and campaign shows a bar: done, started, opened and not opened. Press **See who** (tasks) or **Progress** (campaigns) to see where each ambassador is, which steps they've ticked, and when.

---

## Security update (update 12)

**Step 1: the database.** In Supabase, open **SQL Editor**, press **New query**, paste all of `portal-setup/update-12-security.sql`, and press **Run**. The last line shows the admins and their level. You should see your own email with **(owner)**. It's safe to run again.

If the wrong person is marked owner, run this in a new query, with the right email: `update public.admins set role = 'owner' where email = 'you@example.com';`

**Step 2: two-step login.** In the admin page open **Settings**, then **Your login security**, and press **Set up two-step login**. Scan the square with an authenticator app (Google Authenticator, Microsoft Authenticator or Authy) and type the code. From then on each login needs your password and the 6-digit code from your phone. Owners need two-step login to add or remove admins and to change the security switches.

- Lost your phone? In Supabase open **Authentication**, **Users**, click your user, and remove the authenticator under **Multi-factor authentication**. Then set it up again.
- **Security switches** (owners): require two-step login for every admin, and how many hours an admin login lasts (12 by default).
- **Security log**: every change made in the admin page (who, what and when) and wrong access codes typed in the portal. Nobody can edit or delete it from the website.

**Step 3: the notification sender.** In Supabase open **Edge Functions**, then **notify**, then **Code**. Replace everything with `portal-setup/notify-function.ts` and press **Deploy**. Keep **Verify JWT** off.

---

## Secure chat (update 15)

**Step 1: the database.** In Supabase, open **SQL Editor**, press **New query**, paste all of `portal-setup/update-15-chat.sql`, and press **Run**. You should see **The secure chat is ready**. It's safe to run again. The notification sender doesn't need changing.

**Step 2: your own chat.** In the admin page open **Chat**, choose a chat password and save the recovery code somewhere private.

**Step 3: groups.** Open **Chat**, then **Groups**, then **+ New group**. Tick **Add all active ambassadors now** to put everyone in.

- Ambassadors open **Chat** in the portal and choose their own chat password. It's separate from the access code, because admins can see access codes.
- Lost password: the recovery code brings everything back. Lost both: an owner opens **Chat**, **People**, **Reset chat**. The person starts again and can't read old messages. Speak to them first, so nobody can trick you into it.
- **Roles.** Owners: chat settings, resets and the private chat rule. Admins: create and manage every group. Group admins and moderators: only their own groups.
- **Private chats** can't be opened by admins. An admin can join a group, everyone in it sees that, and they can't read what was said before.
- **Security** shows devices, logins, wrong passwords, suspicious tries and group changes, never messages.

**For developers.** Encryption is in `portal/chat.js` with libsodium (`assets/vendor/libsodium-0.9.0/`, unchanged from npm apart from one import path). All permission checks are in the `chat_*` and `admin_chat_*` database functions. The chat tables can't be read directly by anyone.
