// VRNET fork test: the uniforms that the fork's box projection reads in the GLSL reflection function
// (`vReflectionOffset`, `vBoundingBoxMax`, `vBoundingBoxMin`) are declared by the standard, PBR, and OpenPBR materials,
// with and without uniform buffers, so a box-projected local cubemap compiles in each of them.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { ShaderStore } from "core/Engines/shaderStore";

import "core/Shaders/default.fragment";
import "core/Shaders/pbr.fragment";
import "core/Shaders/openpbr.fragment";

const BoxProjectionDefines = ["#define REFLECTION", "#define REFLECTIONMAP_CUBIC", "#define USE_LOCAL_REFLECTIONMAP_CUBIC"];
const BoxProjectionUniforms = ["vReflectionOffset", "vBoundingBoxMax", "vBoundingBoxMin"];

describe("box projection uniforms in the GLSL material declarations", () => {
    let engine: Engine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    const preprocess = (source: string, supportsUniformBuffers: boolean): string => {
        const options = {
            defines: BoxProjectionDefines,
            indexParameters: { maxSimultaneousLights: 4 },
            isFragment: true,
            shouldUseHighPrecisionShader: true,
            supportsUniformBuffers,
            shadersRepository: "",
            includesShadersStore: ShaderStore.IncludesShadersStore,
            processor: null,
            version: "300",
            platformName: "WEBGL2",
            processingContext: null,
            isNDCHalfZRange: false,
            useReverseDepthBuffer: false,
        } as unknown as _IProcessingOptions;
        let out = "";
        PreProcess(source, options, (code) => (out = code), engine);
        return out;
    };

    it("the reflection function reads the box projection uniforms", () => {
        const code = preprocess("#include<reflectionFunction>", false);
        for (const name of BoxProjectionUniforms) {
            expect(code).toMatch(new RegExp(`\\b${name}\\b`));
        }
    });

    describe.each(["defaultFragment", "pbrFragment", "openpbrFragment"])("%s", (declaration) => {
        it.each([
            ["without uniform buffers", false],
            ["with uniform buffers", true],
        ])("declares them %s", (_label, supportsUniformBuffers) => {
            const code = preprocess(`#include<__decl__${declaration}>`, supportsUniformBuffers);
            for (const name of BoxProjectionUniforms) {
                expect(code).toMatch(new RegExp(`\\bvec3\\s+${name}\\s*;`));
            }
            expect(code).not.toMatch(/vBoundinx/);
        });
    });
});
