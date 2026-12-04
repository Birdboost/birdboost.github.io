/* Birdboost: settings for the personal invitation page (birdboost.github.io/invite/<name>).

   You don't need to edit this file to send invitations: add them in the admin page under
   "Invitations". The admin page can also change the application link and the wording of
   every list below (Invitations > Page wording). What you save there replaces what's here.

   This file is the starting wording, and the place for things that rarely change
   (brand name, logo, social links). Keep the quotes and commas as they are. */
window.BB_INVITE = {
  BRAND: "Birdboost",
  COMMUNITY: "The Flock",
  LOGO: "../assets/logo.png",
  CITY: "Harare",

  // Where "Apply to become an ambassador" goes. The page adds ?src=invite&ref=<their link name>
  // so the application shows which invitation it came from.
  APPLY_URL: "../flock/#apply",

  // Who signs a personal note when the invitation doesn't name anyone.
  DEFAULT_INVITER: "The Birdboost team",

  SOCIAL: [
    ["Instagram", "https://www.instagram.com/birdboost_impact"],
    ["TikTok", "https://www.tiktok.com/@official_birdboost.inc"],
  ],

  // {brand} and {link} are filled in automatically.
  SHARE_TEXT: "Hey! I was invited to apply for the {brand} Ambassador Program and thought you might be a great fit too. Check it out here: {link}",

  INTRO: "We're building a community of people who represent more than just a brand. We're looking for individuals with personality, creativity, influence, and the willingness to grow with us.",

  WHY: "You're receiving this invitation because we see something in you that could align with what we're building: the way you carry yourself, the way you create, and the people who pay attention when you do.",

  // What an ambassador actually does. [title, description]
  ROLE: [
    ["Represent", "Represent the brand authentically through your personality, style, content, and presence."],
    ["Create", "Take part in campaigns, content, events, launches, challenges, and creative projects."],
    ["Connect", "Help introduce Birdboost to new people and new communities."],
    ["Grow", "Develop alongside the brand and gain real experience in branding, content, marketing, networking, and collaboration."],
    ["Participate", "Show up for ambassador activities, campaigns, opportunities, and community experiences."],
  ],

  // This is more than a title. [title, description]
  MORE: [
    ["Professionalism", "You carry the name with you, online and in the room."],
    ["Reliability", "When you say you're in, we can count on you."],
    ["Authenticity", "Your voice, your style. Never a script."],
    ["Respect for the brand", "You care about what it stands for, not just how it looks."],
    ["Consistent communication", "You keep us in the loop, and we do the same for you."],
    ["Showing up", "You take part when opportunities come around."],
    ["Responsible representation", "What you post and how you act reflects the whole Flock."],
    ["Growing together", "You're open to collaborating, learning, and building with us."],
  ],

  // What ambassadors can expect. [title, description]. Never promise payment or free products here.
  EXPECT: [
    ["Early access", "A first look at selected launches before they go public."],
    ["Brand campaigns", "A part in campaigns, depending on the campaign and what it needs."],
    ["Content opportunities", "Shoots, features, and collaborations when they come up."],
    ["Events and experiences", "Invitations to Birdboost moments, depending on the event."],
    ["Networking", "Meet creatives, ambassadors, and the people behind the brand."],
    ["Recognition", "Your work seen and celebrated within the community."],
    ["Rewards and incentives", "Possible rewards, depending on the campaign or opportunity."],
    ["Personal and creative growth", "Experience you can build on, wherever you're headed."],
  ],

  // Who we're looking for. One word or short phrase each.
  WHO: ["Authentic", "Creative", "Reliable", "Confident", "Community-minded", "Passionate about fashion, culture and creativity", "Comfortable on camera", "Here to grow with something, not just promote it"],
};
