export const company = {
  name: 'Sample Controls Integration Co.',
  short: 'Sample Controls',
  tagline: 'Industrial automation, wired right and kept running.',
  email: 'hello@example.com',
  phone: '(555) 010-0142',
  phoneHref: 'tel:+15550100142',
  address: '100 Example Way, Suite 4, Sampleville, ST 00000',
};

export const nav = [
  { label: 'Home', href: '/' },
  { label: 'About', href: '/about/' },
  { label: 'Services', href: '/services/', children: [
    { label: 'All services', href: '/services/' },
    { label: 'Control Engineering', href: '/services/control-engineering/' },
    { label: 'Commercial Electrical', href: '/services/commercial-electrical/' },
    { label: 'Robotics', href: '/services/robotics/' },
  ]},
  { label: 'Videos', href: '/videos/' },
  { label: 'Careers', href: '/careers/' },
  { label: 'Contact', href: '/contact/' },
];

export const services = [
  { slug: 'commercial-electrical', title: 'Commercial Electrical', tone: 'a',
    blurb: 'Panel builds, power distribution and clean retrofits, documented so your maintenance team can follow them.' },
  { slug: 'control-engineering', title: 'Control Engineering', tone: 'b',
    blurb: 'PLC and HMI design, networking and commissioning for lines that cannot afford surprises.' },
  { slug: 'robotics', title: 'Robotics', tone: 'c',
    blurb: 'Cell layout, programming and lifecycle support for robot cells, from first install to year ten.' },
];

export const challenges = [
  { title: 'Unplanned downtime', text: 'Stops that nobody can explain and fixes that take a week to schedule.' },
  { title: 'Rising operating costs', text: 'Energy, scrap and overtime creeping up as equipment ages.' },
  { title: 'Hard-to-connect systems', text: 'Mixed vendors, mixed protocols and no single owner for the whole picture.' },
  { title: 'Thin technical bench', text: 'Experienced controls people are scarce and the knowledge sits in a few heads.' },
];

export const faqs = [
  { q: 'What does automation actually improve?', a: 'Mostly consistency. Repeatable cycle times, fewer manual errors, safer handling of risky tasks and data you can use to schedule maintenance before something fails. (Sample text.)' },
  { q: 'Is a controls project expensive?', a: 'It depends on scope, but most projects are phased so each stage pays for itself before the next begins. We quote fixed phases, not open-ended hours. (Sample text.)' },
  { q: 'How hard is it to get started?', a: 'Start with a walk-through of one line. We list what to fix first, what can wait and what it will take, then you decide. (Sample text.)' },
  { q: 'How do you handle issues after go-live?', a: 'Every system ships with as-built documentation, a remote-support option and a named contact. Response targets are written into the service plan. (Sample text.)' },
  { q: 'What makes you different?', a: 'Small crews, clear drawings and engineers who stay on the job from design through startup. (Sample text.)' },
];

export const values = [
  { title: 'Ownership', text: 'We own the result, including the unglamorous parts like labels, drawings and handover binders.' },
  { title: 'Craftsmanship', text: 'Tidy panels, readable code and documentation that survives the next shift change.' },
  { title: 'Straight talk', text: 'Problems get raised the day we find them, with options and a recommendation.' },
];

export const customers = ['Customer A','Customer B','Customer C','Customer D','Customer E','Customer F'];
export const partners = ['Partner PLC','Partner Drives','Partner Robots','Partner Vision','Partner Safety'];

export const roles = [
  { title: 'Controls Engineer', type: 'Full time', place: 'Sampleville, ST', text: 'Design and commission PLC/HMI systems for discrete manufacturing lines.' },
  { title: 'PLC / HMI Programmer', type: 'Full time', place: 'Hybrid', text: 'Write and test structured PLC code and operator screens from approved specs.' },
  { title: 'Robotics Technician', type: 'Full time', place: 'Travel 40%', text: 'Install, teach and support robot cells at customer sites.' },
  { title: 'Electrical Technician', type: 'Full time', place: 'Sampleville, ST', text: 'Build and test control panels and field wiring to drawing.' },
];

export const videos = [
  { title: 'Robot cell walk-through', len: '2:41', tone: 'c' },
  { title: 'Panel build time-lapse', len: '1:12', tone: 'a' },
  { title: 'HMI screen tour', len: '3:05', tone: 'b' },
  { title: 'Commissioning day', len: '4:20', tone: 'a' },
  { title: 'Vision-guided picking', len: '2:09', tone: 'c' },
  { title: 'Remote support demo', len: '1:48', tone: 'b' },
];
