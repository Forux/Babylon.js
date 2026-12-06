// VRNET fork test: the world box of the drawn mesh that box-projected local cubemaps read (`vBoundingBoxMin`,
// `vBoundingBoxMax`) is written with every draw, not only where a material binds anew.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { type Effect } from "core/Materials/effect";
import { type Material } from "core/Materials/material";
import { BindReflectionMeshBoundingBox } from "core/Materials/materialHelper.functions";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Texture } from "core/Materials/Textures/texture";
import { type UniformBuffer } from "core/Materials/uniformBuffer";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { FreeCamera } from "core/Cameras/freeCamera";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import "core/Meshes/instancedMesh";
import { type Mesh } from "core/Meshes/mesh";
import { type SubMesh } from "core/Meshes/subMesh";
import { Scene } from "core/scene";

import "core/Materials/colorCurves";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/pbr.fragment";
import "core/Shaders/pbr.vertex";
import "core/Shaders/openpbr.fragment";
import "core/Shaders/openpbr.vertex";

interface IDraw {
    mesh: AbstractMesh;
    mustRebind: boolean;
    boxMin: Vector3 | null;
    boxMax: Vector3 | null;
}

const MaterialKinds: Array<[string, (scene: Scene, probe: RenderTargetTexture) => Material]> = [
    [
        "StandardMaterial",
        (scene, probe) => {
            const material = new StandardMaterial("standard", scene);
            material.reflectionTexture = probe;
            return material;
        },
    ],
    [
        "PBRMaterial",
        (scene, probe) => {
            const material = new PBRMaterial("pbr", scene);
            material.reflectionTexture = probe;
            return material;
        },
    ],
    [
        "OpenPBRMaterial",
        (scene, probe) => {
            const material = new OpenPBRMaterial("openpbr", scene);
            material._radianceTexture = probe;
            return material;
        },
    ],
];

describe.each([
    ["without uniform buffers", false],
    ["with uniform buffers", true],
])("reflection mesh box per draw, %s", (_label, useUbo) => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        // OpenPBRMaterial needs WebGL 2; uniform buffers are then on unless disabled.
        (engine as unknown as { _webGLVersion: number })._webGLVersion = 2;
        engine.disableUniformBuffers = !useUbo;
        scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -20), scene);
        camera.setTarget(Vector3.Zero());
        new HemisphericLight("light", new Vector3(0, 1, 0), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // A cube probe with a box, as a local (box-projected) cubemap. The null engine attaches no texture to a cube render
    // target, so a 2D one stands in as a cube. The fork also reads `boundingBoxOffset`, which only `CubeTexture` declares.
    const createProbe = (withBox = true): RenderTargetTexture => {
        const probe = new RenderTargetTexture("probe", 16, scene, false, true);
        probe.isCube = true;
        probe.coordinatesMode = Texture.CUBIC_MODE;
        (probe as unknown as { _textureMatrix: Matrix })._textureMatrix = Matrix.Identity();
        probe.renderList = [];
        if (withBox) {
            probe.boundingBoxSize = new Vector3(40, 40, 40);
        }
        probe.boundingBoxPosition = Vector3.Zero();
        (probe as unknown as { boundingBoxOffset: Vector3 }).boundingBoxOffset = Vector3.Zero();
        return probe;
    };

    // Records, for each draw of the material, the mesh it shows, whether the material bound anew, and the box written.
    const recordDraws = (material: Material): IDraw[] => {
        const draws: IDraw[] = [];
        let current: IDraw | null = null;
        const ubo = (material as unknown as { _uniformBuffer: UniformBuffer })._uniformBuffer;
        expect(ubo.useUbo).toBe(useUbo);
        const updateVector3 = ubo.updateVector3;
        ubo.updateVector3 = (name: string, vector: Vector3) => {
            if (current && name === "vBoundingBoxMin") {
                current.boxMin = vector.clone();
            }
            if (current && name === "vBoundingBoxMax") {
                current.boxMax = vector.clone();
            }
            updateVector3.call(ubo, name, vector);
        };
        const target = material as unknown as {
            _mustRebind: (...args: unknown[]) => boolean;
            bindForSubMesh: (world: Matrix, mesh: Mesh, subMesh: SubMesh) => void;
        };
        const mustRebind = target._mustRebind;
        target._mustRebind = function (...args: unknown[]) {
            const result = mustRebind.apply(this, args);
            if (current) {
                current.mustRebind = result;
            }
            return result;
        };
        const bindForSubMesh = target.bindForSubMesh;
        target.bindForSubMesh = function (world: Matrix, mesh: Mesh, subMesh: SubMesh) {
            current = { mesh: subMesh.getEffectiveMesh(), mustRebind: true, boxMin: null, boxMax: null };
            draws.push(current);
            bindForSubMesh.call(this, world, mesh, subMesh);
            current = null;
        };
        return draws;
    };

    const expectOwnBoxes = (draws: IDraw[]) => {
        for (const draw of draws) {
            const box = draw.mesh.getBoundingInfo().boundingBox;
            expect(draw.boxMin, draw.mesh.name).not.toBeNull();
            expect(draw.boxMin!.equals(box.minimumWorld), draw.mesh.name).toBe(true);
            expect(draw.boxMax!.equals(box.maximumWorld), draw.mesh.name).toBe(true);
        }
    };

    describe.each(MaterialKinds)("%s", (_name, createMaterial) => {
        const createScene = async () => {
            const material = createMaterial(scene, createProbe());
            const first = CreateBox("first", { size: 1 }, scene);
            first.position.x = -4;
            const second = CreateBox("second", { size: 2 }, scene);
            second.position.x = 4;
            // A mirrored instance is drawn on its own, and Babylon binds it with its source mesh.
            const mirrored = first.createInstance("mirrored");
            mirrored.position.y = 3;
            mirrored.scaling.x = -1;
            for (const mesh of [first, second]) {
                mesh.material = material;
            }
            await scene.whenReadyAsync();
            return { material, meshes: [first, second, mirrored] as AbstractMesh[] };
        };

        it("writes the box of the mesh each draw shows, also where the material does not bind anew", async () => {
            const { material, meshes } = await createScene();
            const draws = recordDraws(material);
            scene.render();
            scene.render();

            expect(new Set(draws.map((draw) => draw.mesh))).toEqual(new Set(meshes));
            expect(draws.some((draw) => !draw.mustRebind)).toBe(true);
            expectOwnBoxes(draws);
        });

        it("writes the box with every draw of a frozen material", async () => {
            const { material, meshes } = await createScene();
            scene.render();
            material.freeze();
            scene.render();
            const draws = recordDraws(material);
            scene.render();
            scene.render();

            expect(new Set(draws.map((draw) => draw.mesh))).toEqual(new Set(meshes));
            expectOwnBoxes(draws);
        });

        // With uniform buffers, a frozen material whose buffer is in sync skips rewriting its material-level uniforms
        // when it binds anew; a different box must not undo that, so it is written after that check.
        it.runIf(useUbo)("keeps a frozen material's uniforms unwritten when the box differs between two of its meshes", async () => {
            const material = createMaterial(scene, createProbe());
            const other = new StandardMaterial("other", scene);
            // Drawn in creation order, so the other material is drawn between the two meshes and the second binds anew.
            scene.setRenderingOrder(0, (a, b) => a.getMesh().uniqueId - b.getMesh().uniqueId);
            const first = CreateBox("first", { size: 1 }, scene);
            first.position.x = -4;
            const between = CreateBox("between", { size: 1 }, scene);
            between.material = other;
            const second = CreateBox("second", { size: 2 }, scene);
            second.position.x = 4;
            first.material = material;
            second.material = material;
            await scene.whenReadyAsync();
            scene.render();
            material.freeze();
            scene.render();
            scene.render();

            const draws = recordDraws(material);
            const ubo = (material as unknown as { _uniformBuffer: Record<string, unknown> })._uniformBuffer;
            const written: string[][] = [];
            // Values the materials write with every draw (OpenPBR's thickness scales with the mesh's world matrix).
            const perDraw = new Set(["cameraInfo", "vTextureRepetitionHexTilingParams", "vGeometryThickness", "vBoundingBoxMin", "vBoundingBoxMax"]);
            for (const method of Object.keys(ubo).filter((key) => key.startsWith("update") && typeof ubo[key] === "function")) {
                const original = ubo[method] as (name: string, ...rest: unknown[]) => void;
                ubo[method] = function (this: unknown, name: string, ...rest: unknown[]) {
                    if (!perDraw.has(name) && draws.length > 0) {
                        written[draws.length - 1] ??= [];
                        written[draws.length - 1].push(name);
                    }
                    return original.call(this, name, ...rest);
                };
            }
            scene.render();
            scene.render();

            expect(draws.map((draw) => draw.mesh.name)).toEqual(["first", "second", "first", "second"]);
            expect(draws.every((draw) => draw.mustRebind)).toBe(true);
            expectOwnBoxes(draws);
            expect(written.flat()).toEqual([]);
        });

        it("writes no box where the drawing effect does not read it", async () => {
            // A probe without a box is not box-projected, so the effect has no USE_LOCAL_REFLECTIONMAP_CUBIC.
            const material = createMaterial(scene, createProbe(false));
            const box = CreateBox("box", { size: 1 }, scene);
            box.material = material;
            await scene.whenReadyAsync();
            const draws = recordDraws(material);
            scene.render();

            expect(draws.length).toBeGreaterThan(0);
            for (const draw of draws) {
                expect(draw.boxMin).toBeNull();
                expect(draw.boxMax).toBeNull();
            }
        });
    });
});

describe("BindReflectionMeshBoundingBox", () => {
    const LOCAL = "#define REFLECTION\n#define REFLECTIONMAP_CUBIC\n#define USE_LOCAL_REFLECTIONMAP_CUBIC\n";
    const CUBIC = "#define REFLECTION\n#define REFLECTIONMAP_CUBIC\n";

    const effect = (defines: string, ready = true) => ({ defines, isReady: () => ready }) as unknown as Effect;
    const mesh = (x: number) =>
        ({ getBoundingInfo: () => ({ boundingBox: { minimumWorld: new Vector3(x, 0, 0), maximumWorld: new Vector3(x + 1, 0, 0) } }) }) as unknown as AbstractMesh;
    // The submesh's material defines hold the state of the effect being compiled, which can differ from the drawing one.
    const subMesh = (shown: AbstractMesh, local: boolean) => ({ getEffectiveMesh: () => shown, materialDefines: { USE_LOCAL_REFLECTIONMAP_CUBIC: local } }) as unknown as SubMesh;
    const bind = (drawing: Effect, sub: SubMesh) => {
        const writes: string[] = [];
        const ubo = { updateVector3: (name: string, value: Vector3) => writes.push(`${name} ${value.x}`) } as unknown as UniformBuffer;
        BindReflectionMeshBoundingBox(drawing, ubo, sub);
        return writes;
    };

    it("writes the box of the mesh the draw shows", () => {
        expect(bind(effect(LOCAL), subMesh(mesh(5), true))).toEqual(["vBoundingBoxMax 6", "vBoundingBoxMin 5"]);
    });

    it("decides from the defines of the drawing effect", () => {
        expect(bind(effect(LOCAL), subMesh(mesh(1), false))).toEqual(["vBoundingBoxMax 2", "vBoundingBoxMin 1"]);
        expect(bind(effect(CUBIC), subMesh(mesh(1), true))).toEqual([]);
        expect(bind(effect("#define REFLECTIONMAP_CUBIC\n#define USE_LOCAL_REFLECTIONMAP_CUBIC\n#define REFLECTIONOVERALPHA\n"), subMesh(mesh(1), true))).toEqual([]);
    });

    it("reads the defines again until the effect is ready", () => {
        const compiling = effect(CUBIC, false);
        expect(bind(compiling, subMesh(mesh(1), true))).toEqual([]);
        (compiling as unknown as { defines: string }).defines = LOCAL;
        expect(bind(compiling, subMesh(mesh(1), true))).toEqual(["vBoundingBoxMax 2", "vBoundingBoxMin 1"]);
    });
});
