// Regenerate the 48 self-contained workspace SVGs with node scripts/workspace-avatars.mjs.
import { mkdirSync, writeFileSync } from "node:fs";
const dir = new URL("../apps/web/public/avatars/", import.meta.url);
mkdirSync(dir, {recursive:true});
const ink="#101014", cream="#fff4de", gold="#ffcf39", red="#fa4725", mint="#8deac5", sky="#65bafa",
  blue="#143cca", violet="#b99bfa", orange="#ff793c", pink="#ff92bf", coral="#ff707b", green="#04b585";
const backgrounds = [
  [gold,"#869fff",mint,coral,violet,sky,orange,mint],
  [violet,mint,"#829bfa",gold,mint,sky,pink,"#809efa"],
  [sky,violet,gold,"#869fff",pink,mint,sky,violet],
  [coral,"#869fff",mint,violet,sky,orange,violet,mint],
  [violet,coral,gold,mint,sky,"#869fff",pink,"#869fff"],
  [mint,"#869fff",violet,"#869fff",pink,gold,sky,orange],
];

const path=(d,fill=ink)=>`<path fill="${fill}" d="${d}"/>`;
const line=(d,stroke=ink,w=3)=>`<path fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`;
const oval=(x,y,r,fill=ink,ry=r)=>`<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${ry}" fill="${fill}"/>`;
const box=(x,y,w,h,r,fill=ink)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
const turn=(s,a=-12,x=48,y=55)=>`<g transform="rotate(${a} ${x} ${y})">${s}</g>`;
const repeat=(n,draw)=>Array.from({length:n},(_,i)=>draw(i)).join("");
const eyes=(x=53,y=57,a=-18)=>turn(box(x,y,7,17,3.5,cream)+box(x+12,y,7,17,3.5,cream),a,x+9,y+8);
const dome=oval(48,79,37,ink,44);
const face=dome+eyes();
const star=(x,y,r)=>path(repeat(10,i=>{
  const a=i*Math.PI/5,b=i%2?r*.5:r;
  return (i?"L":"M")+Math.round(x+b*Math.sin(a))+" "+Math.round(y-b*Math.cos(a));
})+"Z",ink);
let index=0;
function avatar(name,art) {
  const bg=backgrounds[Math.floor(index/8)][index%8];
  const file=String(++index).padStart(2,"0");
  writeFileSync(new URL(file+".svg",dir),`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" width="96" height="96"><title>${name}</title><defs><clipPath id="c"><circle cx="48" cy="48" r="48"/></clipPath></defs><g clip-path="url(#c)"><path fill="${bg}" d="M0 0H96V96H0Z"/>${art}</g></svg>\n`);
}
// Desk crew
avatar("Beanie",face+turn(oval(48,17,8,red)+path("M13 48Q13 19 48 19T83 48Z",red)+box(8,39,80,17,6,red)+line("M10 43Q48 38 86 43M17 44v10m12-11v11m12-12v12m13-12v12m12-11v11m12-10v10",ink,2),-9));
avatar("Cat",path("M11 80 21 14 47 42 72 17 85 82Z")+face);
avatar("Square frames",dome+turn(line("M9 42 22 69H42L46 47H13M46 48H52L56 70H77L86 47H52",cream,5),-5));
avatar("Headphones",face+turn(line("M10 65V52a38 38 0 0 1 76 0v13",mint,7)+box(3,47,18,32,9,mint)+box(76,47,18,32,9,mint),-8));
avatar("Beret",face+turn(oval(47,38,44,blue,16)+path("M43 29Q36 10 46 12Q49 13 46 29",blue),-24));
avatar("Sprout",face+path("M47 38V28C15 30 25 0 43 16L49 23C62 -3 84 17 63 25L52 28V39Z",gold));
avatar("Bucket hat",face+turn(oval(47,51,45,ink,8)+path("M2 51 17 36 24 17Q48 13 72 18L80 38 92 51Z",cream),-14));
avatar("Punk",path("M13 68 5 35 27 44 25 10 46 36 57 8 65 37 88 20 80 65Z",coral)+oval(49,88,38,ink,39)+eyes(54,60));
// Curiosities
avatar("Rabbit",path("M27 58C-1 -6 60 -7 36 30L38 49C47 2 98 19 80 34C66 45 51 23 48 58Z")+face);
avatar("Detective",face+turn(path("M10 40Q15 15 44 16Q77 16 82 42L95 51H8Z",gold)+oval(10,46,8,gold,17)+line("M44 17Q32 11 37 9L47 13 53 9M44 17Q36 29 40 46",ink,2.5),-10));
const starFrame=x=>turn(star(x,55,21).replace(ink,cream)+star(x,55,13),-10,x);
avatar("Star shades",dome+turn(starFrame(29)+starFrame(68)+box(45,51,8,4,2,cream)));
avatar("Curl",path("M27 51C34 34 75 23 50 12Q37 7 32 22C24 -6 88 0 64 48Z")+face);
avatar("Mushroom",face+turn(path("M6 46C9 4 68 -8 89 37Q97 54 75 54H23Q5 54 6 46",red)+oval(24,39,8,cream)+oval(49,23,9,cream)+oval(74,39,8,cream),-10));
avatar("Puppy",face+turn(path("M27 37Q1 36 5 70Q15 94 27 37M62 34Q70 76 85 65Q97 45 62 34",violet)));
avatar("Diver",dome+turn(box(20,47,59,27,9,sky)+box(26,52,47,17,6)+line("M64 80H81Q88 80 88 71V30",sky,6)+box(84,21,8,11,3))+eyes(48,52,-10));
avatar("Paper boat",face+turn(path("M5 24 33 38 53 15 70 40 92 28 77 55H18Z",cream)+line("M27 35 68 41 80 35",ink,2),-6));
// Night shift
avatar("Scarf",dome+turn(box(4,64,89,27,13,red)+line("M18 70V85M40 70V86M63 70V86M83 70V83",cream,10),-7)+eyes(49,48));
avatar("Bat",path("M43 61Q7 12 2 54Q14 49 15 62Q26 56 28 74M50 58Q83 4 96 43Q81 39 81 55Q70 50 68 68")+oval(48,84,30)+eyes(48,62));
avatar("Cap",face+turn(path("M10 48Q11 15 40 15Q64 15 71 43Z",green)+oval(70,45,25,green,6)+oval(36,15,4,green,2),-18));
avatar("Moon",face+turn(path("M41 12A23 23 0 1 0 76 35A24 24 0 0 1 41 12",cream),6));
avatar("Hard hat",face+turn(path("M11 45A35 34 0 0 1 81 45",orange)+box(7,40,85,10,5,orange)+line("M36 14Q41 23 40 35M52 12Q58 24 56 35",ink,2.5),-12));
avatar("Round frames",dome+turn(oval(34,59,18,cream)+oval(69,59,18,cream)+oval(34,59,13)+oval(69,59,13)+line("M40 56v7M75 56v7",cream,5),-7));
avatar("Bow",face+turn(path("M47 37C5 2 9 61 47 42C80 72 90 7 47 37",coral)+oval(47,39,8,red),10));
avatar("Fountain",face+path("M45 39C40 26 14 37 20 21Q28 5 45 39M50 34C27 1 62 -3 50 34M54 38C62 1 92 21 73 28Q60 29 54 38",blue));

// Costumes
avatar("Ghost",path("M5 79Q11 14 45 16Q78 14 91 80Q83 97 72 83Q64 76 59 91Q50 103 40 88Q29 77 23 89Q13 97 5 79",cream)+turn(oval(49,55,23,ink,16))+eyes(47,45));
avatar("Lightning",face+path("M16 12H32L23 31H34L14 55 19 36H8ZM60 6H77L65 26H78L53 51 59 30H48Z",gold));
avatar("Visor",face+turn(path("M5 34 91 43 75 57 63 48 27 57Z",coral),-10));
avatar("Frog",oval(48,65,39,"#a6d922")+[24,72].map(x=>oval(x,30,15,"#a6d922")+oval(x,30,9,cream)+oval(x+2,29,5)).join("")+oval(48,80,30,ink,33)+eyes(48,61));
avatar("Daisy",repeat(7,i=>turn(oval(48,27,16,cream,22),i*360/7,48,55))+oval(48,72,26,ink,32)+eyes(47,57));
avatar("Classic computer",turn(box(12,15,72,74,6,cream)+box(19,22,58,46,4)+box(54,73,16,3,1)+oval(75,74,2)+line("M59 80H69",ink,2)+eyes(44,37,-10),-5));
avatar("Ram",face+turn(path("M40 39C15 2 -5 44 13 51C33 61 38 32 22 33Q13 36 20 43Q18 35 25 39Q28 51 15 45Q8 25 28 31L38 45M56 39C81 2 101 44 83 51C63 61 58 32 74 33Q83 36 76 43Q78 35 71 39Q68 51 81 45Q88 25 68 31L58 45",cream)));
avatar("Cowboy",face+turn(path("M3 34Q16 43 23 40Q25 5 38 15L47 21Q60 2 68 16L72 37Q95 20 92 36Q89 53 73 53H18Q6 52 3 34",orange)));
// Oddities
avatar("Saucer",face+turn(oval(46,34,19,cream)+path("M2 45Q41 4 94 45Q68 68 2 45","#5936bb")+line("M5 46H90",cream,4)+[25,47,69].map(x=>oval(x,37,5,cream)).join(""),-9));
avatar("Chef",face+turn(box(25,28,47,27,3,cream)+oval(24,28,14,cream)+oval(47,23,18,cream)+oval(70,28,14,cream)+line("M36 36v12M48 34v14M60 36v12"),-5));
avatar("Bear",oval(22,39,14)+oval(71,35,14)+face);
avatar("Summit",path("M8 72 47 9 88 72",blue)+path("M27 42 47 9 69 43 55 35 46 47 37 35Z",cream)+oval(48,87,40,ink,34)+eyes(54,63));
avatar("Star",path("M46 4 60 29 91 33 69 54 74 83 46 70 19 84 24 54 3 34 33 29Z",pink)+oval(48,87,34,ink,36)+eyes(53,62));
avatar("Crab",path("M21 57 19 40Q0 30 15 9L24 23 35 13Q45 35 28 40L32 54M73 53 76 36Q95 23 81 7L73 20 62 12Q51 33 68 38L62 53",red)+oval(48,82,34,ink,36)+eyes(53,61));
avatar("Tennis",face+turn(path("M9 40Q43 30 84 41L86 53Q45 44 8 53Z","#cef23f")));
avatar("Cloud",face+turn([15,32,52,72,82].map((x,i)=>oval(x,[43,30,24,30,44][i],[13,17,19,15,11][i],cream)).join("")+oval(49,39,25,cream,11),-5));
// Explorers
avatar("Astronaut",oval(48,57,38,cream,41)+box(4,51,88,26,8,cream)+turn(box(17,33,63,49,22)+line("M25 53Q25 42 36 41","#676473",4))+eyes(48,49));
avatar("Fox",path("M9 87 18 11 47 33 77 7 89 88Z",red)+path("M22 39 24 21 37 35M58 32 73 18 74 38",cream)+oval(51,87,32,ink,40)+eyes(53,61));
avatar("Crown",face+turn(path("M14 18 33 33 48 9 65 33 82 18 77 50H19Z",gold)+oval(14,18,5,gold)+oval(48,10,5,gold)+oval(82,18,5,gold),-11));
avatar("Wizard",face+path("M4 61 22 48 32 21 15 29 34 4 74 40 94 44Z","#7c27c9"));
avatar("Butterfly",turn(oval(27,35,14,cream,29),-37,27,35)+turn(oval(69,32,14,cream,29),37,69,32)+oval(48,78,33,ink,36)+eyes(49,56));
avatar("Dinosaur",path("M4 76 4 54 24 57 17 28 41 41 46 14 66 37 82 25 84 69Z",green)+oval(48,86,34,ink,38)+eyes(52,61));
avatar("Bowler",face+turn(path("M16 44Q15 12 45 12Q76 12 76 44",red)+box(16,33,60,8,1)+box(5,40,86,12,6,red)));
avatar("Sunrise",repeat(9,i=>turn(box(44,6,8,25,1,gold),(i-4)*21,48,67))+oval(48,77,33,ink,37)+eyes(51,55));
if(index!==48) throw Error("Incomplete workspace avatar set");

