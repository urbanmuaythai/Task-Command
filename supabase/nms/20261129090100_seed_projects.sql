-- Starter projects (29 Nov 2026): 12 Days of Christmas + Gala Awards Night.
-- Added as Ram. Statuses and notes are where each piece of work stood on 29 Nov 2026;
-- anyone can change them in the app afterwards. Run once, after 20261129090000_projects.sql.

begin;

with ws as (
  select '2ac84d5d-65c8-494b-8c0f-d5e25b52ff22'::uuid as id
),
ram as (
  -- Ram's staff row has no auth_user_id; use the username login (ram@staff…) he signs in with.
  select s.id as staff_id,
         coalesce(s.auth_user_id,
                  (select u.id from auth.users u where u.email = 'ram@staff.urbanmuaythai.com')) as user_id
  from public.staff s where s.username = 'ram'::citext
),
mel as (
  select s.id as staff_id from public.staff s where s.username = 'melissa.urban'::citext
),
projects as (
  insert into public.tc_projects (workspace_id, name, description, color, due_date, position, created_by, created_by_name)
  select ws.id, v.name, v.description, v.color, v.due::date, v.pos, ram.user_id, 'Ram'
  from ws, ram, (values
    ('12 Days of Christmas Sale',
     'One deal a day, 1–12 Dec (Day 12 Thailand Tour runs 12–25 Dec). Intro reel 30 Nov 6pm, then daily reels, emails and gym posters.',
     '#c8102e', '2026-12-12', 1),
    ('Gala Awards Night',
     'Sat 5 Dec 2026. Videos for the big screen plus the social posts in the lead-up.',
     '#f5b921', '2026-12-05', 2)
  ) v(name, description, color, due, pos)
  returning id, name
),
tasks as (
  insert into public.tc_requests (workspace_id, project_id, title, details, priority, due_date, status,
                                  created_by, created_by_name, assigned_to, assigned_to_name,
                                  last_update, last_update_by_name, last_update_at)
  select ws.id, p.id, v.title, v.details, v.priority, v.due::date, v.status,
         ram.user_id, 'Ram',
         case v.owner when 'mel' then mel.staff_id when 'ram' then ram.staff_id end,
         case v.owner when 'mel' then 'Mel' when 'ram' then 'Ram' else '' end,
         v.latest, case when v.latest <> '' then 'Ram' else '' end,
         case when v.latest <> '' then now() end
  from ws, ram, mel, projects p
  join (values
    -- 12 Days of Christmas
    ('12 Days of Christmas Sale', 'Post the intro reel (FB + IG)',
     'Mon 30 Nov, 6pm. Vertical reel for IG, square version for Facebook.',
     'high', '2026-11-30', 'doing', 'ram',
     'Rendered: vertical reel + Facebook square version. Next: final check, then schedule for 6pm.'),
    ('12 Days of Christmas Sale', 'Get the real product links from WordPress',
     'All 12 product links returned 404 on 27 Nov (still drafts). Once published, update links.json and run update_links.py: it refreshes the captions, email data and poster QR codes.',
     'high', '2026-11-30', 'waiting', 'ram',
     'Waiting on the 12 product pages to be published.'),
    ('12 Days of Christmas Sale', 'Confirm the Day 11 deal (normal price for 50% OFF)',
     'Day 11 has no normal price in the master doc. Posters currently show $100 → $50.',
     'high', '2026-11-30', 'todo', 'mel', ''),
    ('12 Days of Christmas Sale', 'Finish the 12 Clubworx emails',
     'All 12 are in 12 Days Emails\READY TO PASTE. Last step: swap IMAGE_URL for each slide''s Clubworx-hosted image link, then load them into the "12 Days Of Xmas" automation.',
     'high', '2026-11-30', 'doing', 'ram',
     'Emails written and laid out; Day 1 is already live in Clubworx. Image links still to add.'),
    ('12 Days of Christmas Sale', 'Daily reels, Days 1–12',
     'One reel per day (vertical + Facebook square). Captions in Daily Reels\CAPTIONS-and-SCHEDULE.md.',
     'normal', '2026-11-30', 'doing', 'ram',
     'All 12 rendered. Check the Day 3 and Day 8 product links before posting.'),
    ('12 Days of Christmas Sale', 'Schedule the daily posts (7am, 1–12 Dec)',
     'Facebook + Instagram, one per day, using the captions file.',
     'normal', '2026-11-30', 'todo', 'ram', ''),
    ('12 Days of Christmas Sale', 'Print and put up the gym QR posters',
     'Posters\All-12-posters.pdf (A4). Print only after the product links are live, or the QR codes go to dead pages.',
     'normal', '2026-12-01', 'todo', 'ram', ''),
    ('12 Days of Christmas Sale', 'Update the sales tracker each day',
     '12-days-sales-tracker.xlsx in the sale folder.',
     'normal', '2026-12-12', 'todo', null, ''),
    -- Gala Awards Night
    ('Gala Awards Night', '2026 Fight Recap video (big screen)',
     '16:9 for the venue screen. Fight results still to confirm: Tom, Harry, Chelsea, Nat, Ethan, Ben, Mia.',
     'high', '2026-12-04', 'doing', 'ram',
     'Cut is built. Waiting on fight results to be confirmed for 7 fighters.'),
    ('Gala Awards Night', 'Award winner videos (one per award)',
     'Fighter of the Year, Fight of the Year, KO of the Year, Heart of Urban, Rise Award, Urban Warrior.',
     'high', '2026-12-04', 'waiting', 'ram',
     'Need footage of Zander, Izzy and Aanya from Mel or the gym (none on the promoters'' pages).'),
    ('Gala Awards Night', 'Community Events video',
     'Songkran Challenge, Winter Weapon, Urban Muaythai Olympics, Hard Spar Nights. Uses commercial songs: fine for the gala screen, not for social media.',
     'normal', '2026-12-04', 'doing', 'ram',
     'Version 4 rendered (7:00). Ready to show Mel.'),
    ('Gala Awards Night', '"What we built in 2026" showcase video',
     'Mel''s showcase: Vision, Kickstarter and the 3 levels, Kids & Teens Academy, Gradings, Fight Team, Urban Razor.',
     'normal', '2026-12-04', 'doing', 'ram',
     'First cut built (3:00).'),
    ('Gala Awards Night', 'Post the Gala sneak-peek reel (IG)',
     '31-second reel showing every nominee, with no winner hints.',
     'normal', '2026-12-01', 'doing', 'ram',
     'Reel and cover made 29 Nov. Next: post it.'),
    ('Gala Awards Night', 'Test every video on the venue screen',
     'Play each file start to finish on the gala laptop/screen; check sound levels.',
     'normal', '2026-12-04', 'todo', 'ram', '')
  ) v(project, title, details, priority, due, status, owner, latest) on v.project = p.name
  returning id
)
insert into public.tc_request_updates (request_id, author_id, author_name, status, note)
select t.id, ram.user_id, 'Ram', null, 'Task added to the project.'
from tasks t, ram;

commit;
