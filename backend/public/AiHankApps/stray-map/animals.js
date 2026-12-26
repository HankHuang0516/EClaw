/* The Stray Map App's animal types, states and conditions with their text keys and marks, shared by the map page
   and the Settings page. The values are the App API's own; the keys name entries of the page catalog. */
(() => {
    'use strict';
    // Common types first; the rest are chosen from the land and water groups, as in the App.
    const ANIMALS = { cat: ['cat', '🐱'], dog: ['dog', '🐶'], bird: ['bird', '🐦'], rabbit: ['rabbit', '🐰'],
        hamster: ['animalHamster', '🐹'], guinea_pig: ['animalGuineaPig', '🐹'], mouse: ['animalMouse', '🐭'], rat: ['animalRat', '🐀'], ferret: ['animalFerret', '🦦'],
        fox: ['animalFox', '🦊'], raccoon: ['animalRaccoon', '🦝'], squirrel: ['animalSquirrel', '🐿️'], hedgehog: ['animalHedgehog', '🦔'], bat: ['animalBat', '🦇'],
        turtle: ['animalTurtle', '🐢'], snake: ['animalSnake', '🐍'], lizard: ['animalLizard', '🦎'], frog: ['animalFrog', '🐸'],
        deer: ['animalDeer', '🦌'], boar: ['animalBoar', '🐗'], goat: ['animalGoat', '🐐'], sheep: ['animalSheep', '🐑'], pig: ['animalPig', '🐷'], horse: ['animalHorse', '🐴'], donkey: ['animalDonkey', '🫏'], cow: ['animalCow', '🐮'],
        monkey: ['animalMonkey', '🐒'], otter: ['animalOtter', '🦦'], skunk: ['animalSkunk', '🦨'], badger: ['animalBadger', '🦡'], bear: ['animalBear', '🐻'], kangaroo: ['animalKangaroo', '🦘'], camel: ['animalCamel', '🐪'], alpaca: ['animalAlpaca', '🦙'],
        fish: ['animalFish', '🐟'], tropical_fish: ['animalTropicalFish', '🐠'], blowfish: ['animalBlowfish', '🐡'], shark: ['animalShark', '🦈'], dolphin: ['animalDolphin', '🐬'], whale: ['animalWhale', '🐋'], seal: ['animalSeal', '🦭'], sea_lion: ['animalSeaLion', '🦭'],
        octopus: ['animalOctopus', '🐙'], squid: ['animalSquid', '🦑'], jellyfish: ['animalJellyfish', '🪼'], crab: ['animalCrab', '🦀'], lobster: ['animalLobster', '🦞'], shrimp: ['animalShrimp', '🦐'], seahorse: ['animalSeahorse', '🐴'], starfish: ['animalStarfish', '⭐'], crocodile: ['animalCrocodile', '🐊'],
        other: ['otherAnimal', '🐾'] };
    const COMMON = ['cat', 'dog', 'bird', 'rabbit'];
    const LAND = ['hamster', 'guinea_pig', 'mouse', 'rat', 'ferret', 'fox', 'raccoon', 'squirrel', 'hedgehog', 'bat', 'turtle', 'snake', 'lizard', 'frog',
        'deer', 'boar', 'goat', 'sheep', 'pig', 'horse', 'donkey', 'cow', 'monkey', 'otter', 'skunk', 'badger', 'bear', 'kangaroo', 'camel', 'alpaca'];
    const WATER = ['fish', 'tropical_fish', 'blowfish', 'shark', 'dolphin', 'whale', 'seal', 'sea_lion', 'octopus', 'squid', 'jellyfish', 'crab', 'lobster', 'shrimp', 'seahorse', 'starfish', 'crocodile'];
    const STATUSES = { recently_seen: 'statusRecentlySeen', not_seen_recently: 'statusNotSeenRecently', cared_for: 'statusCaredFor', adopted: 'statusAdopted',
        hospitalized: 'statusHospitalized', deceased: 'statusDeceased', unknown: 'statusUnknown' };
    const CONDITIONS = { normal: 'conditionNormal', injured: 'conditionInjured', severely_injured: 'conditionSeverelyInjured', trapped: 'conditionTrapped',
        juvenile: 'conditionJuvenile', possibly_pregnant: 'conditionPossiblyPregnant', possibly_lost_pet: 'conditionPossiblyLostPet' };
    const ANSWERS = { yes: 'answerYes', no: 'answerNo', unknown: 'answerUnknown' };
    // The App's ring colours: what has become of the animal, at a glance.
    const RINGS = { recently_seen: '#4b9b8a', cared_for: '#4a90e2', adopted: '#6eae73', hospitalized: '#e1755a', not_seen_recently: '#f0b84b', deceased: '#637078', unknown: '#87949a' };
    const URGENT = ['severely_injured', 'trapped'];
    // The photo-card page filters by these kinds; every other type counts as its "other".
    const KIND_OF = { cat: 'CAT', dog: 'DOG', bird: 'BIRD', rabbit: 'RABBIT' };
    for (const list of [COMMON, LAND, WATER]) for (const type of list) if (!Object.hasOwn(ANIMALS, type)) throw Error(`animal type ${type} has no entry`);
    // A list's photo comes as Flickr's "_q": a 150-pixel square cut out of its middle. That does for a pin on the map; a card is
    // larger, and an animal at the edge of its photo would lose its head. The whole photo, in the size a card needs.
    const SQUARE = /^(https:\/\/live\.staticflickr\.com\/\d+\/\d+_[a-f0-9]+)_q\.jpg$/;
    const wholePhoto = url => String(url).replace(SQUARE, (_, photo) => `${photo}_${window.devicePixelRatio > 1 ? 'z' : 'n'}.jpg`);
    window.StrayMapAnimals = Object.freeze({ wholePhoto, ANIMALS, COMMON, LAND, WATER, STATUSES, CONDITIONS, ANSWERS, RINGS, URGENT: new Set(URGENT), KIND_OF });
})();
