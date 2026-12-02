/**
 * @typedef {Object} Kernel
 * @property {string[]} variableNames
 * @property {number[]} outputShape
 * @property {Function} userCode 
 */

/**
 *
 * @param {MathBackendCPU} backend
 * @param {Kernel} kernel 
 * @param {Array<.TensorInfo>} inputs 
 * @param {DataType} dtype
 * @returns {Tensor}
 */
function runCode(backend, kernel, inputs, dtype) {
    const inputData = inputs.map((value) => { return backend.data.get(value.dataId).values; });

    //create getter functions for every variable name, clamping the input.
    const tempData = {}
    kernel.variableNames.forEach((name, index) => {
        const funName=`get${capFirstLetter(name)}`;
        const shape = inputs[index].shape;
        const data = inputData[index];
        const generic = function (...args) {
            for (let i = 0; i < args.length; i++) {
                args[i] = clampInt(args[i], 0, shape[i]);
            }
            return data[flatten(args, shape)];
        };
        // Ikki o'lchamli kirish (eng ko'p chaqiriladi) — o'sha clampInt va flatten hisobi, massiv yaratmasdan
        tempData[funName] = shape.length !== 2 ? generic : function (y, x) {
            if (arguments.length !== 2) return generic.apply(null, arguments);
            const row = Math.min(Math.max(y, 0), shape[0] - 1);
            const column = Math.min(Math.max(x, 0), shape[1] - 1);
            return data[(0 + row * shape[1]) + column];
        };
    });
    tempData.int=Math.trunc;
    tempData.atan=Math.atan2;

    // Asl kodda mathjs zeros/map/flatten edi (har element uchun yangi obyektlar — juda sekin). Xuddi shu tartibda
    // (qator bo'yicha) har bir chiqish nuqtasi uchun userCode chaqiriladi, natija tekis massivda
    const shape = kernel.outputShape;
    const size = shape.reduce((total, n) => total * n, 1);
    const output = new Array(size);
    const coords = new Array(shape.length).fill(0);
    let out;
    let index;
    tempData.setOutput = (newValue) => { out = Number.isNaN(newValue) ? 0 : Math.fround(newValue); }
    tempData.getOutputCoords = () => { return index; }
    const userCode = kernel.userCode.bind(tempData);
    for (let flat = 0; flat < size; flat++) {
        index = coords.slice();
        out = undefined;
        userCode();
        output[flat] = out;
        for (let d = shape.length - 1; d >= 0; d--) {
            if (++coords[d] < shape[d]) break;
            coords[d] = 0;
        }
    }
    return backend.makeOutput(output, shape, dtype);
}

/**
 * 
 * @param {string} word 
 * @returns 
 */
function capFirstLetter(word) {
    return word[0].toUpperCase() + word.substring(1);
}

function clampInt(n, min, max) {
    return Math.min(Math.max(n, min), max - 1);
}
/**
 * 
 * @param {number[]} input 
 * @param {number[]} max 
 * @returns 
 */
function flatten(input, max) {
    return input.reduce((prev, current, index) => {
        for (let i = index + 1; i < max.length; i++) {
            current *= max[i];
        }
        return prev + current;
    },0);
}

export { runCode };